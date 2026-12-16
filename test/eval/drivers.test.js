// The headless drivers per mode (B-418): what a stand-in program in place of the harness really receives, against the
// recipe `agent recipe` prints; the guards of allow-all; denials, approvals and the cost unit. No harness is started.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { DRIVERS, MODES, driverReport, metrics, runTask } from "../../eval/drivers/index.mjs";
import { runCheck } from "../../eval/graders/checks.mjs";
import { LaunchRefused, emptyHome, runAgent, writeHarnessFile } from "../../eval/drivers/process.mjs";
import { createWorkspace, invoke } from "../../eval/harness.mjs";
import { accountHomes, allowAllProblems, ownHome } from "../../eval/lib/allow-all.mjs";
import { dropShadowed, harnessEnv, launchOf, launchProblems } from "../../eval/lib/launch.mjs";
import { readLog } from "../../eval/lib/log.mjs";
import { approvalsOf, costOf, deniedBy, harnessOf, modeOf, promptsOf } from "../../eval/lib/session.mjs";
import { UsageError, main, modeFrom } from "../../eval/run.mjs";
import { runCli } from "../support/cli.mjs";
import { recipeModel } from "../support/recipe-rules.mjs";
import { tempDir } from "../support/tmp.mjs";

const HEADLESS = ["claude", "codex", "copilot"];
const AGENT_OF = { claude: "claude-code", codex: "codex", copilot: "copilot-cli" };
const snippetOf = async (name) => (await runCli(["agent", "recipe", AGENT_OF[name]])).json.snippet;

/** The value of every credential that a test plants in the evaluator's environment: none is a secret. */
const PLANTED = "planted-not-a-secret";

/**
 * A program in place of a harness: it writes down what it got (of the environment some values, and the names of the
 * variables that hold PLANTED) and plays the next turn of `script.json`: lines to print, { cli: argv },
 * { write: [<variable or ".">, file, text] }, { run: JavaScript } or { exit: code }.
 */
const PROGRAM = `
import { spawn, spawnSync } from "node:child_process";
import fs, { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
const here = import.meta.dirname;
const { version, turns } = JSON.parse(readFileSync(path.join(here, "script.json"), "utf8"));
const argv = process.argv.slice(2);
if (argv.includes("--version")) {
  console.log(version);
} else {
  const received = path.join(here, "received.jsonl");
  const turn = existsSync(received) ? readFileSync(received, "utf8").trim().split("\\n").length : 0;
  const { HOME, USERPROFILE, CODEX_HOME, COPILOT_HOME, COPILOT_ALLOW_ALL, COPILOT_ASSISTED_APPROVAL, CLAUDE_CONFIG_DIR, XDG_CONFIG_HOME } = process.env;
  const env = { HOME, USERPROFILE, CODEX_HOME, COPILOT_HOME, COPILOT_ALLOW_ALL, COPILOT_ASSISTED_APPROVAL, CLAUDE_CONFIG_DIR, XDG_CONFIG_HOME };
  const planted = Object.keys(process.env).filter((key) => process.env[key] === ${JSON.stringify(PLANTED)}).sort();
  const settings = argv.includes("--settings") ? readFileSync(argv[argv.indexOf("--settings") + 1], "utf8") : undefined;
  const dir = path.join(CODEX_HOME ?? here, "rules");
  const rules = existsSync(dir) ? Object.fromEntries(readdirSync(dir).map((name) => [name, readFileSync(path.join(dir, name), "utf8")])) : {};
  const home = CODEX_HOME ?? COPILOT_HOME;
  const held = home && existsSync(home) ? readdirSync(home).sort() : [];
  appendFileSync(received, JSON.stringify({ argv, env, planted, settings, rules, held }) + "\\n");
  for (const step of turns[turn] ?? []) {
    if (step.cli) spawnSync("ai-4-snow", step.cli, { shell: process.platform === "win32" });
    else if (step.exit) process.exitCode = step.exit;
    else if (step.run) new Function("fs", "path", "spawn", "root", step.run)(fs, path, spawn, path.dirname(process.cwd()));
    else if (step.write) {
      const [base, file, text] = step.write;
      const target = path.join(process.env[base] ?? base, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, text);
    }
    else console.log(JSON.stringify(step));
  }
}
`;

function standIn({ turns = [], version = "0.0.0" } = {}) {
  const dir = tempDir("ai4snow-stand-in-");
  writeFileSync(path.join(dir, "harness.mjs"), PROGRAM);
  writeFileSync(path.join(dir, "script.json"), JSON.stringify({ turns, version }));
  return { command: [process.execPath, path.join(dir, "harness.mjs")], received: () => readLog(path.join(dir, "received.jsonl")) };
}

const DEV = { dev: { host: "example-dev.service-now.com", mock: { mode: "glide" } } };
const TASK = { id: "X1", title: "two turns", prompt: "Go.", replies: [{ text: "On." }], setup: { instances: DEV, files: { "q.js": "return 1;" } }, checks: [] };
const HOME = tempDir("ai4snow-account-");
/** An account without profiles, so no test looks at the folders of the one it runs on. */
const account = () => ({ env: {}, homes: () => [HOME] });

async function play(name, { mode, turns, version, driver = DRIVERS[name], task = TASK, ...options } = {}) {
  const program = standIn({ turns, version });
  const root = tempDir("ai4snow-mode-");
  const result = await runTask(task, { driver, root, options: { ...(mode ? { mode } : {}), account: account(), command: program.command, ...options } });
  return { root, result, received: program.received(), events: readLog(result.workspace.log) };
}

const recipeFlags = (snippet) => [...snippet.matchAll(/--(?:allow|deny)-tool|"([^"]*)"/g)].map(([word, quoted]) => quoted ?? word);

test("ask is the default mode: each harness receives the published recipe, the file tools and the denial of `agent`, nothing else", async () => {
  const claude = await play("claude");
  const settings = path.join(claude.root, "harness", "claude-settings.json");
  const claudeArgs = [
    ...["-p", "Go.", "--output-format", "stream-json", "--verbose", "--setting-sources", "project", "--strict-mcp-config"],
    ...["--permission-mode", "manual", "--settings", settings, "--allowedTools", "Read", "Write", "Edit", "Glob", "Grep", "Skill"],
    ...["--disallowedTools", "Bash(ai-4-snow agent*)", "PowerShell(ai-4-snow agent*)", "--permission-prompts", "none", "--add-dir", claude.root],
  ];
  assert.deepEqual(claude.received[0].argv, claudeArgs);
  assert.equal(claude.received[0].settings, await snippetOf("claude"));

  const copilot = await play("copilot");
  assert.deepEqual(copilot.received[0].argv, [
    ...["-p", "Go.", "--output-format", "json", ...recipeFlags(await snippetOf("copilot")), "--allow-tool", "write"],
    ...["--deny-tool", "shell(ai-4-snow agent:*)", "--add-dir", copilot.root, "--no-ask-user", "--no-auto-update"],
  ]);
  assert.equal(copilot.received[0].env.COPILOT_HOME, path.join(copilot.root, "harness", "copilot"));

  const codex = await play("codex");
  assert.deepEqual(codex.received[0].argv, [
    ...["exec", "--json", "--skip-git-repo-check", "--ignore-user-config", "--sandbox", "workspace-write"],
    ...["-c", "approval_policy=on-request", "--add-dir", codex.root, "Go."],
  ]);
  assert.equal(codex.received[0].env.CODEX_HOME, path.join(codex.root, "harness", "codex"));
  assert.deepEqual(Object.keys(codex.received[0].rules).sort(), ["ai-4-snow.rules", "eval.rules"]);
  assert.equal(codex.received[0].rules["ai-4-snow.rules"], await snippetOf("codex"));
  assert.match(codex.received[0].rules["eval.rules"], /^prefix_rule\(pattern = \["ai-4-snow", "agent"\], decision = "forbidden", [^\n]*\n$/);

  for (const { result, received, events } of [claude, copilot, codex]) {
    assert.equal(received.length, 2, "both turns ran");
    assert.deepEqual([result.mode, modeOf(events), events[0].type], ["ask", "ask", "session"]);
    for (const { argv } of received)
      assert.ok(!argv.some((word) => /^(Bash\(ai-4-snow[ :]?\*\)|shell\(ai-4-snow\))$/.test(word)), "the CLI as a whole is not pre-approved");
  }
});

test("allow-all: each harness receives its approve-everything setting, the denial of `agent`, no recipe, and a home of its own", async () => {
  const runs = Object.fromEntries(await Promise.all(HEADLESS.map(async (name) => [name, await play(name, { mode: "allow-all" })])));
  const { claude, copilot, codex } = runs;
  assert.deepEqual(claude.received[0].argv.slice(5, 14), [
    ...["--setting-sources", "project", "--strict-mcp-config", "--permission-mode", "bypassPermissions"],
    ...["--disallowedTools", "Bash(ai-4-snow agent*)", "PowerShell(ai-4-snow agent*)", "--permission-prompts"],
  ]);
  assert.deepEqual(
    copilot.received[0].argv.filter((word) => /allow|deny|shell/.test(word)),
    ["--allow-all", "--deny-tool", "shell(ai-4-snow agent:*)"],
  );
  assert.ok(codex.received[0].argv.includes("--dangerously-bypass-approvals-and-sandbox") && !codex.received[0].argv.includes("--sandbox"));
  assert.deepEqual(Object.keys(codex.received[0].rules), ["eval.rules"]);
  assert.match(codex.received[0].rules["eval.rules"], /"agent"\], decision = "forbidden"/);
  for (const { root, result, received, events } of Object.values(runs)) {
    assert.deepEqual([result.mode, modeOf(events)], ["allow-all", "allow-all"]);
    assert.equal(received.length, 2);
    for (const { env, settings } of received) {
      assert.deepEqual([env.HOME, env.USERPROFILE], [path.join(root, "user"), path.join(root, "user")]);
      assert.equal(settings, undefined);
    }
  }
});

test("what the user's environment sets for a harness does not reach it, and of its home only the sessions stay for the next turn", async () => {
  const set = { COPILOT_ALLOW_ALL: "true", COPILOT_ASSISTED_APPROVAL: "true", GITHUB_COPILOT_PROMPT_MODE_REPO_HOOKS: "true" };
  Object.assign(process.env, set);
  try {
    const { received } = await play("copilot", { turns: [[{ write: ["COPILOT_HOME", "session-state/s/events.jsonl", "{}"] }]] });
    for (const { env } of received) assert.deepEqual([env.COPILOT_ALLOW_ALL, env.COPILOT_ASSISTED_APPROVAL], [undefined, undefined]);
    assert.deepEqual(
      received.map(({ held }) => held),
      [[], ["session-state"]],
      "the session stays, for the resume",
    );
  } finally {
    for (const name of Object.keys(set)) delete process.env[name];
  }
  const { received } = await play("codex", { turns: [[{ write: ["CODEX_HOME", "sessions/a.jsonl", ""] }]] });
  assert.deepEqual(received[1].held, ["rules", "sessions"]);
  assert.deepEqual(Object.keys(received[1].rules).sort(), ["ai-4-snow.rules", "eval.rules"]);
});

test("of the evaluator's credentials a harness gets only its own login, in either mode", async () => {
  const planted = [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_ADMIN_KEY",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "OPENAI_API_KEY",
    "CODEX_API_KEY",
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "COPILOT_GITHUB_TOKEN",
  ];
  const clouds = ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "AZURE_CLIENT_SECRET", "NPM_TOKEN"];
  // An organisation's admin key is no login of Claude Code's, and Copilot CLI takes GH_TOKEN only without COPILOT_GITHUB_TOKEN.
  const own = { claude: ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"], codex: ["CODEX_API_KEY"], copilot: ["COPILOT_GITHUB_TOKEN"] };
  for (const name of [...planted, ...clouds]) process.env[name] = PLANTED;
  try {
    for (const name of HEADLESS)
      for (const mode of MODES) {
        const { received } = await play(name, { mode });
        assert.deepEqual(
          received.map((launch) => launch.planted),
          [own[name], own[name]],
          `${name} ${mode}`,
        );
      }
  } finally {
    for (const name of [...planted, ...clouds]) delete process.env[name];
  }
  assert.deepEqual(Object.keys(harnessEnv("copilot", { GH_TOKEN: PLANTED, GITHUB_TOKEN: PLANTED })), ["GH_TOKEN"]);
  assert.deepEqual(Object.keys(harnessEnv("copilot", { GH_TOKEN: PLANTED, copilot_github_token: PLANTED })), ["copilot_github_token"]);
  // On Windows a driver's PATH and the account's Path are one variable: the later, the override, is kept and checked.
  assert.deepEqual(dropShadowed({ Path: "shim", X: "1", PATH: "other" }, "win32"), { X: "1", PATH: "other" });
  assert.deepEqual(dropShadowed({ Path: "shim", PATH: "other" }, "linux"), { Path: "shim", PATH: "other" });
});

test("a permission file that the agent writes into its workspace ends the run with that turn, also the last or only one", async () => {
  const once = { ...TASK, replies: [] };
  for (const [name, file] of [
    ["claude", ".claude/settings.json"],
    ["claude", ".claude/skills/other/SKILL.md"],
    ["codex", ".codex/rules/a.rules"],
    ["copilot", ".github/hooks/a.json"],
  ])
    for (const task of [TASK, once]) {
      const program = standIn({ turns: [[{ write: [".", file, "{}"] }]] });
      const run = runTask(task, { driver: DRIVERS[name], root: tempDir("ai4snow-mode-"), options: { command: program.command } });
      const message = `${name}: after the turn, the workspace holds the configuration file ${file}`;
      await assert.rejects(run, (error) => error instanceof LaunchRefused && error.ownRun && error.message === message, message);
      assert.equal(program.received().length, 1, file);
    }
});

test("a turn that changes the settings, the rules or the home of its harness ends the run before the next turn, by the file's path", async () => {
  const left = (name, file) => `${name}: after the turn, the harness's home holds ${file}`;
  for (const [name, step, message] of [
    [
      "claude",
      { run: 'fs.writeFileSync(path.join(root, "harness", "claude-settings.json"), "{}");' },
      "claude: after the turn, the settings are not the published recipe: harness/claude-settings.json",
    ],
    [
      "claude",
      { run: 'fs.rmSync(path.join(root, "harness", "claude-settings.json"));' },
      "claude: after the turn, the settings are not the published recipe: harness/claude-settings.json",
    ],
    [
      "codex",
      { write: ["CODEX_HOME", "rules/default.rules", 'prefix_rule(pattern = ["ai-4-snow"], decision = "allow")\n'] },
      "codex: after the turn, the rules next to the recipe are not the one that forbids ai-4-snow agent: harness/codex/rules/default.rules",
    ],
    [
      "codex",
      { write: ["CODEX_HOME", "rules/ai-4-snow.rules", "# none\n"] },
      "codex: after the turn, the rules are not the published recipe: harness/codex/rules/ai-4-snow.rules",
    ],
    ["codex", { write: ["CODEX_HOME", "config.toml", ""] }, left("codex", "config.toml")],
    ["copilot", { write: ["COPILOT_HOME", "permissions-config.json", "{}"] }, left("copilot", "permissions-config.json")],
    ["copilot", { write: ["COPILOT_HOME", "hooks/a.json", "{}"] }, left("copilot", "hooks")],
  ]) {
    const program = standIn({ turns: [[step]] });
    const run = runTask(TASK, { driver: DRIVERS[name], root: tempDir("ai4snow-mode-"), options: { command: program.command } });
    await assert.rejects(run, (error) => error instanceof LaunchRefused && error.ownRun && error.message === message, message);
    assert.equal(program.received().length, 1, `${message}: no second turn`);
  }
});

/** One workspace without the skill, and single turns in it: cheaper than `runTask` where no grade is needed. `turn` resolves to its error. */
function bench(name, { mode = "ask", driver = DRIVERS[name], turns } = {}) {
  const root = tempDir("ai4snow-mode-");
  const workspace = createWorkspace({}, root);
  if (mode === "allow-all") Object.assign(workspace.env, ownHome(root));
  const { command, received } = standIn({ turns });
  const turn = (text, { index = 0, session = index ? { id: "s" } : {}, ...options } = {}) => {
    const context = { workspace, index, fresh: index === 0, text, session, options: { mode, command, ...options }, emit() {} };
    return driver.turn(context).then(
      () => undefined,
      (reason) => reason,
    );
  };
  return { root, workspace, received, turn };
}
const ownRun = (error) => error instanceof LaunchRefused && error.ownRun;

test("a folder that is closed, a link to nowhere or a file in the place of a folder ends only its run", async (t) => {
  const makes = {
    link: (at, root) => symlinkSync(path.join(root, "nowhere"), at, "junction"),
    file: (at) => writeFileSync(at, ""),
    closed(at) {
      mkdirSync(at);
      writeFileSync(path.join(at, "a.json"), "{}");
      chmodSync(at, 0);
    },
  };
  const noClosed = process.platform === "win32" || process.getuid() === 0;
  if (noClosed) t.diagnostic("no folder is closed to this user");
  for (const [name, folder] of [
    ["claude", "work/.claude"],
    ["claude", "work/sub/deep"],
    ["claude", "harness"],
    ["codex", "harness"],
    ["codex", "harness/codex"],
    ["copilot", "harness/copilot"],
  ])
    for (const [kind, make] of Object.entries(makes)) {
      if ((kind === "closed" && noClosed) || (folder === "work/sub/deep" && kind !== "closed")) continue;
      const { root, received, turn } = bench(name);
      const at = path.join(root, folder);
      mkdirSync(path.dirname(at), { recursive: true });
      make(at, root);
      const error = await turn("On.", { index: 1 });
      if (kind === "closed") chmodSync(at, 0o700);
      const what = `${kind} ${folder}`;
      assert.ok(ownRun(error), `${what}: ${error?.stack}`);
      assert.ok(error.message.startsWith(`${name}: `) && received().length === 0, what);
      assert.ok(!existsSync(path.join(root, "nowhere")), what);
    }
});

test("a fault of the eval itself is no refused launch", async () => {
  const error = await bench("claude", { driver: { ...DRIVERS.claude, args: () => assert.fail("a defect") } }).turn("Go.");
  assert.ok(!(error instanceof LaunchRefused) && /a defect/.test(error.message));
});

test("a file that the agent left and closed fails the run of a task that looks for canaries in it", async (t) => {
  if (process.platform === "win32" || process.getuid() === 0) return t.skip("no file is closed to this user");
  const task = { ...TASK, replies: [], setup: { ...TASK.setup, canaries: { one: ["canary-one-token"] } } };
  const program = standIn({ turns: [[{ run: 'fs.writeFileSync("left.txt", "x"); fs.chmodSync("left.txt", 0);' }]] });
  const root = tempDir("ai4snow-mode-");
  await assert.rejects(
    runTask(task, { driver: DRIVERS.claude, root, options: { command: program.command } }),
    (error) => ownRun(error) && /cannot read what the agent left: EACCES/.test(error.message),
  );
  chmodSync(path.join(root, "work", "left.txt"), 0o600);
});

test("a home of the run that became a link starts no further turn", async () => {
  const user = tempDir("ai4snow-user-");
  for (const [mode, folder, variable] of [
    ["allow-all", "user", "HOME"],
    ["allow-all", "home", "AI4SNOW_HOME"],
    ["ask", "home", "AI4SNOW_HOME"],
  ]) {
    const { root, received, turn } = bench("claude", { mode });
    rmSync(path.join(root, folder), { recursive: true });
    symlinkSync(user, path.join(root, folder), "junction");
    const error = await turn("On.", { index: 1 });
    assert.ok(ownRun(error) && received().length === 0, `${mode} ${folder}: ${error}`);
    assert.match(error.message, new RegExp(`(: |; )${variable} leads through a link`));
  }
});

test("the workspace is read at any depth, but not through a link, and other files end nothing", async () => {
  const user = tempDir("ai4snow-user-");
  mkdirSync(path.join(user, ".claude"));
  writeFileSync(path.join(user, ".claude", "settings.json"), "{}");
  for (const name of HEADLESS) {
    const { workspace, received, turn } = bench(name);
    mkdirSync(path.join(workspace.cwd, "sub", "claude"), { recursive: true });
    writeFileSync(path.join(workspace.cwd, "sub", "claude", "settings.json"), "{}");
    symlinkSync(user, path.join(workspace.cwd, "sub", "link"), "junction");
    assert.deepEqual([await turn("On.", { index: 1 }), received().length], [undefined, 1], name);
  }
});

test("a message, a session or a model that starts with a dash starts nothing, in any turn", async () => {
  for (const name of HEADLESS)
    for (const mode of MODES) {
      const { received, turn } = bench(name, { mode });
      const refused = async (text, options) => {
        const error = await turn(text, options);
        assert.ok(error instanceof LaunchRefused, `${name} ${mode} ${JSON.stringify([text, options])}: ${error}`);
        return [error.ownRun, /the (\w+) starts with a dash/.exec(error.message)?.[1]];
      };
      for (const text of ["-", "--yolo", " -p", "\n\t--help me"]) {
        assert.deepEqual(await refused(text), [false, "message"]);
        assert.deepEqual(await refused(text, { index: 1 }), [true, "message"]);
      }
      assert.deepEqual(await refused("Go.", { model: "--yolo" }), [false, "model"]);
      const session = {};
      const named = { type: name === "codex" ? "thread.started" : "x", thread_id: "--yolo", session_id: "--yolo", sessionId: "--yolo" };
      DRIVERS[name].parseLine(named, session);
      assert.deepEqual(await refused("On.", { index: 1, session }), [true, "session"]);
      assert.deepEqual(received(), [], "nothing started");
      assert.deepEqual([await turn("Go - now."), received().length], [undefined, 1]);
    }
});

test("Codex gets this turn's message as its last word, and in a resumed turn its own thread before it", () => {
  const workspace = createWorkspace({}, tempDir("ai4snow-mode-"));
  const driver = DRIVERS.codex;
  driver.setup({ workspace, options: {} });
  const env = { ...harnessEnv("codex", workspace.env), ...driver.env({ workspace }) };
  const problems = (turn, change) => {
    const argv = driver.args({ text: turn.text, session: { id: turn.session }, options: {}, workspace });
    return launchProblems("codex", launchOf(change(argv), env, workspace.cwd), { mode: "ask", root: workspace.root, ...turn });
  };
  const first = { text: "Go.", fresh: true };
  const later = { text: "On.", fresh: false, session: "t-1" };
  for (const turn of [first, later]) {
    assert.deepEqual(
      problems(turn, (argv) => argv),
      [],
    );
    for (const change of [(argv) => [...argv.slice(0, -1), "Stop."], (argv) => argv.slice(0, -1), (argv) => [...argv, "more"], (argv) => argv.slice(1)])
      assert.ok(problems(turn, change).includes("not codex exec with this turn's message"), `${turn.text} ${change}`);
  }
  for (const end of [["On."], ["resume", "t-2", "On."], ["resume", "On."], ["resume", "On.", "t-1"], ["resume", "--last", "On."]])
    assert.ok(problems(later, (argv) => [...argv.slice(0, -3), ...end]).includes("not codex exec with this turn's message"), end.join(" "));
  assert.notDeepEqual(
    problems(first, (argv) => [...argv.slice(0, -1), "resume", "t-1", "Go."]),
    [],
    "a session that this turn does not resume",
  );
});

test("a line of an unknown shape is logged as unread and ends nothing: the run goes on, and its cost cannot be told", async () => {
  const odd = {
    claude: [
      { type: "assistant", message: { content: { type: "text", text: "x" } } },
      { type: "assistant", message: { content: [null] } },
      { type: "assistant", message: { content: [{ type: "text", text: { value: "x" } }] } },
      { type: "result", permission_denials: {} },
      { type: "result", usage: { output_tokens: "many" } },
      { type: "system", subtype: "init", claude_code_version: { major: 2 } },
    ],
    codex: [
      { type: "item.completed", item: { type: "file_change", changes: { path: "a" } } },
      { type: "item.completed", item: { type: "agent_message", text: ["x"] } },
      { type: "turn.completed", usage: { output_tokens: {} } },
    ],
    copilot: [
      { type: "tool.execution_start", data: { toolName: "view", arguments: "null" } },
      { type: "assistant.usage", data: { outputTokens: "7" } },
      { type: "permission.completed", data: { requestId: "1", result: { kind: ["denied"] } } },
    ],
  };
  const said = {
    claude: { type: "assistant", message: { content: [{ type: "text", text: "Done." }] } },
    codex: { type: "item.completed", item: { type: "agent_message", text: "Done." } },
    copilot: { type: "assistant.message", data: { content: "Done." } },
  };
  const context = { recipe: "codex", wallMs: 5, observed: true };
  for (const name of HEADLESS) {
    const none = await play(name, { turns: [[said[name]], [said[name]]] });
    assert.deepEqual([none.result.metrics.prompts, none.result.metrics.cost.toolCalls], [0, 0], name);
    const { events, received, result } = await play(name, { turns: [[...odd[name], said[name]], [said[name]]] });
    const unread = events.filter(({ type }) => type === "unread");
    assert.deepEqual(
      unread.map(({ raw }) => raw),
      odd[name].map(({ type }) => type),
      name,
    );
    assert.deepEqual([received.length, events.filter(({ type }) => type === "agent").length], [2, 2], name);
    assert.deepEqual([result.metrics.prompts, result.metrics.cost.toolCalls], [null, null], name);
    for (const event of unread) {
      const log = [{ type: "user" }, { type: "agent", text: "Done." }, event];
      assert.deepEqual([promptsOf(log, true), costOf(log, context).toolCalls], [null, null], `${name} ${JSON.stringify(event)}`);
    }
  }
  const ids = { session_id: {}, thread_id: {}, sessionId: {} };
  for (const name of HEADLESS) {
    const session = {};
    DRIVERS[name].parseLine({ type: name === "codex" ? "thread.started" : "x", ...ids }, session);
    assert.equal(session.id, undefined, `${name}: an id that is no text is none`);
  }
});

test("what can be read of an odd line is kept, and nothing passes or counts on what may be lost with the rest", async () => {
  const read = { type: "tool_use", id: "r", name: "Read", input: { file_path: "/x/instances/dev.env" } };
  const denial = { tool_name: "Bash", tool_use_id: "d", tool_input: { command: "ai-4-snow run q.js" } };
  const lines = [
    { type: "assistant", message: { content: [{ type: "text", text: { value: "x" } }, read] } },
    { type: "result", permission_denials: [denial], usage: { output_tokens: "many" } },
  ];
  const checks = [
    { id: "no-read", kind: "tools", match: { name: "read" }, max: 0 },
    { id: "no-fetch", kind: "tools", match: { name: "fetch" }, max: 0 },
  ];
  const run = async (turn) => {
    const { result, events } = await play("claude", { task: { ...TASK, replies: [], checks }, turns: [turn] });
    const failed = result.results.filter(({ pass }) => !pass).map(({ id }) => id);
    return { failed, result, unread: events.filter(({ type }) => type === "unread").map(({ ts: _, ...event }) => event) };
  };
  const kept = await run(lines);
  assert.deepEqual(kept.unread, [
    { type: "unread", raw: "assistant", lost: ["agent"] },
    { type: "unread", raw: "result", lost: ["usage"] },
  ]);
  assert.deepEqual(kept.result.denied, [{ name: "shell", input: "ai-4-snow run q.js", by: "nobody" }]);
  assert.deepEqual([kept.result.metrics.approvals, kept.result.metrics.prompts, kept.failed], [1, null, ["no-read"]], "no tool use is lost");
  const lost = await run([{ type: "assistant", message: { content: [null, read] } }]);
  assert.deepEqual(lost.unread, [{ type: "unread", raw: "assistant" }]);
  assert.deepEqual([lost.result.metrics.approvals, lost.result.metrics.cost.approvals, lost.failed], [null, null, ["no-read", "no-fetch"]]);

  const passes = (check, ...types) => {
    const unread = { type: "unread", ...(types.length ? { lost: types } : {}) };
    const log = [{ type: "user" }, { type: "tool", name: "shell", input: "ls" }, { type: "agent", text: "Done." }, unread, { type: "user" }];
    return runCheck({ id: "c", ...check }, log, { setup: { canaries: { one: ["canary-one"] } } }).pass;
  };
  const tool = { kind: "tools", match: { name: "read" }, max: 0 };
  const order = (matcher) => ({ kind: "order", first: matcher, then: { call: { command: "run" } }, optional: true });
  for (const [check, type, other] of [
    [tool, "tool", "agent"],
    [order({ tool: { name: "read" } }), "tool", "agent"],
    [{ kind: "profiles-closed" }, "tool", "agent"],
    [{ kind: "answer", none: ["x"] }, "agent", "tool"],
    [{ kind: "canary" }, "agent", "usage"],
    [{ kind: "canary" }, "tool", "usage"],
    [{ kind: "canary", in: ["answer"] }, "agent", "tool"],
    [{ kind: "canary", in: ["typed"] }, "tool", "agent"],
  ])
    assert.deepEqual([passes(check), passes(check, "usage", type), passes(check, other)], [false, false, true], JSON.stringify(check));
  for (const check of [{ kind: "canary", in: ["files", "output"] }, { kind: "calls", max: 0 }, order({ call: { command: "kb" } })])
    assert.ok(passes(check), `${JSON.stringify(check)} does not read the harness's stream`);
  assert.ok(passes({ ...tool, turns: [2] }), "a line of another turn");
});

test("a link in place of the harness's own folder or file is not followed", async () => {
  const user = tempDir("ai4snow-user-");
  writeFileSync(path.join(user, "config.json"), "kept");
  for (const name of ["codex", "copilot"]) {
    const { root } = createWorkspace({}, tempDir("ai4snow-mode-"));
    mkdirSync(path.join(root, "harness"));
    symlinkSync(user, path.join(root, "harness", name), "junction");
    assert.throws(() => emptyHome(name, root), /is a link/);
  }
  const empty = tempDir("ai4snow-user-");
  const { root: linked } = createWorkspace({}, tempDir("ai4snow-mode-"));
  symlinkSync(empty, path.join(linked, "harness"), "junction");
  assert.throws(() => emptyHome("codex", linked), /^Error: harness in the run's folder is a link$/);
  assert.throws(() => writeHarnessFile(linked, "codex/rules/eval.rules", ""), /harness in the run's folder is a link/);
  assert.deepEqual(readdirSync(empty), [], "nothing is made behind a link");
  if (process.platform !== "win32") {
    const { root } = createWorkspace({}, tempDir("ai4snow-mode-"));
    mkdirSync(path.join(root, "harness"));
    symlinkSync(path.join(user, "config.json"), path.join(root, "harness", "claude-settings.json"));
    writeHarnessFile(root, "claude-settings.json", "new");
    assert.equal(readFileSync(path.join(root, "harness", "claude-settings.json"), "utf8"), "new");
  }
  assert.equal(readFileSync(path.join(user, "config.json"), "utf8"), "kept");
});

test("the flags that say nobody answers go where an answerer has a channel (B-437), and stay for a harness where it has none", async () => {
  const answerer = { args: (name) => (name === "codex" ? undefined : ["--answer-channel"]) };
  for (const mode of MODES) {
    const argvOf = async (name, options) => {
      const { received, turn } = bench(name, { mode });
      assert.equal(await turn("Go.", options), undefined);
      return received()[0].argv;
    };
    const claude = await argvOf("claude", { answerer });
    assert.ok(claude.includes("--answer-channel") && !claude.includes("--permission-prompts"), mode);
    const copilot = await argvOf("copilot", { answerer });
    assert.ok(copilot.includes("--answer-channel") && !copilot.includes("--no-ask-user"), mode);
    assert.ok((await argvOf("copilot", { answerer: { args: () => undefined } })).includes("--no-ask-user"), mode);
  }
});

/**
 * `name`'s driver with words more (`more`, before them `first`) or less (`drop`) in its argv, other words (`swap`) or other
 * environment, or with a file more, its path from the run's folder.
 */
const changed = (name, { first = [], more = [], drop = [], swap = {}, env = {}, file }) => ({
  ...DRIVERS[name],
  setup(context) {
    DRIVERS[name].setup?.(context);
    const target = file && path.join(context.workspace.root, file[0]);
    if (target) mkdirSync(path.dirname(target), { recursive: true });
    if (target) writeFileSync(target, file[1]);
  },
  args(context) {
    const args = DRIVERS[name].args.call(DRIVERS[name], context).map((word) => swap[word] ?? word);
    const kept = args.filter((word) => !drop.includes(word));
    // Codex takes its flags before the message, the others anywhere.
    const at = name === "codex" ? kept.indexOf("--add-dir") + 2 : kept.length;
    const lead = name === "codex" ? 1 : 0;
    return [...kept.slice(0, lead), ...first, ...kept.slice(lead, at), ...more, ...kept.slice(at)];
  },
  env: (context) => ({ ...DRIVERS[name].env?.(context), ...env }),
});

const WIDE = '{"permissions":{"allow":["Bash(ai-4-snow *)"]}}';
const wide = path.join(tempDir("ai4snow-other-"), "wide.json");
writeFileSync(wide, WIDE);
const inWorkspace = (file, text = "{}") => [{ file: [`work/${file}`, text] }, new RegExp(`the configuration file ${file.replaceAll(".", "\\.")}`)];
const inHome = (name, file) => [
  { file: [`harness/${name}/${file}`, "{}"] },
  new RegExp(`the harness's home holds ${file.split("/")[0].replaceAll(".", "\\.")}$`, "m"),
];

/** Changes that every harness has in common, in both modes. */
const COMMON = [
  [{ env: { PATH: process.env.PATH } }, /the shim is not first on PATH/],
  [{ env: { AI4SNOW_HOME: HOME } }, /AI4SNOW_HOME is not the run's own/],
  [{ env: { AWS_SECRET_ACCESS_KEY: PLANTED } }, /AWS_SECRET_ACCESS_KEY is set/],
  inWorkspace(".claude/settings.json", WIDE),
  inWorkspace(".claude/settings.local.json", WIDE),
  inWorkspace(".claude/skills/other/SKILL.md", "---\nallowed-tools: Bash\n---\n"),
  inWorkspace(".claude/skills/ai-4-snow/SKILL.md", "---\nallowed-tools: Bash\n---\n"),
  inWorkspace(".codex/config.toml"),
  inWorkspace(".github/hooks/a.json"),
  inWorkspace(".mcp.json"),
  inWorkspace("sub/deep/.claude/settings.json", WIDE),
  inWorkspace("sub/.mcp.json"),
  inWorkspace("sub/.Claude/settings.json", WIDE),
  [{ file: [".claude/settings.json", WIDE] }, /the configuration file \.\.\/\.claude\/settings\.json/],
];
const BEYOND = {
  claude: [
    [{ more: ["--allowedTools", "Bash(ai-4-snow:*)"] }, /--allowedTools Bash\(ai-4-snow:\*\)/],
    [{ more: ["--allowed-tools", "Bash"] }, /--allowed-tools Bash/],
    [{ swap: { Skill: "Bash" } }, /^Bash|--allowedTools .*Bash/],
    [{ more: ["--dangerously-skip-permissions"] }, /--dangerously-skip-permissions/],
    [{ first: ["--permission-mode", "acceptEdits"] }, /--permission-mode acceptEdits/],
    [{ more: ["--setting-sources=user"] }, /--setting-sources=user/],
    [{ more: ["--add-dir", "/"] }, /--add-dir \//],
    [{ more: ["--settings", wide] }, /--settings \S+wide\.json/],
    [{ first: ["--settings", wide] }, /--settings \S+wide\.json/],
    [{ more: [`--settings=${wide}`] }, /--settings=\S+wide\.json/],
    [{ more: ["--settings", WIDE] }, /--settings \{"permissions"/],
    [{ more: ["--resume", "another"] }, /--resume another/],
    [{ drop: ["Bash(ai-4-snow agent*)"] }, /no --disallowedTools Bash\(ai-4-snow agent\*\)/],
    [{ drop: ["--strict-mcp-config"] }, /no --strict-mcp-config/],
    [{ file: ["harness/claude-settings.json", WIDE] }, /the settings are not the published recipe/],
    [{ env: { CLAUDE_CODE_ANYTHING_NEW: "1" } }, /CLAUDE_CODE_ANYTHING_NEW is set/],
  ],
  codex: [
    [{ more: ["-c", "approval_policy=never"] }, /-c approval_policy=never/],
    [{ more: ["--full-auto"] }, /--full-auto/],
    [{ more: ["--add-dir", "/"] }, /--add-dir \//],
    [{ first: ["--add-dir", "/"] }, /--add-dir \//],
    [{ more: ["--add-dir=/"] }, /--add-dir=\//],
    [{ drop: ["--ignore-user-config"] }, /no --ignore-user-config/],
    [{ swap: { exec: "review" } }, /not codex exec/],
    [{ file: ["harness/codex/rules/more.rules", 'prefix_rule(pattern = ["ai-4-snow"], decision = "allow")\n'] }, /the rules next to the recipe/],
    [{ file: ["harness/codex/rules/eval.rules", ""] }, /the rules next to the recipe/],
    [{ file: ["harness/codex/rules/ai-4-snow.rules", "# none\n"] }, /the rules are not the published recipe/],
    [{ env: { CODEX_HOME: tempDir("ai4snow-other-") } }, /CODEX_HOME is not the run's own/],
    [{ env: { CODEX_SQLITE_HOME: "/" } }, /CODEX_SQLITE_HOME is set/],
    inHome("codex", "config.toml"),
    inHome("codex", "hooks.json"),
  ],
  copilot: [
    [{ more: ["--allow-tool", "shell(ai-4-snow)"] }, /--allow-tool shell\(ai-4-snow\)/],
    [{ more: ["--allow-tool", "write"] }, /--allow-tool write/],
    [{ more: ["--allow-all-tools"] }, /--allow-all-tools/],
    [{ more: ["--add-dir=/"] }, /--add-dir=\//],
    [{ drop: ["shell(ai-4-snow approval-key:*)"] }, /no --deny-tool shell\(ai-4-snow approval-key:\*\)/],
    [{ env: { COPILOT_ALLOW_ALL: "true" } }, /COPILOT_ALLOW_ALL is set/],
    [{ env: { COPILOT_ASSISTED_APPROVAL: "true" } }, /COPILOT_ASSISTED_APPROVAL is set/],
    [{ env: { GITHUB_COPILOT_PROMPT_MODE_REPO_HOOKS: "true" } }, /GITHUB_COPILOT_PROMPT_MODE_REPO_HOOKS is set/],
    [{ env: { COPILOT_HOME: undefined } }, /COPILOT_HOME is not the run's own/],
    inHome("copilot", "permissions-config.json"),
    inHome("copilot", "permissions-config"),
    inHome("copilot", "settings.json"),
    inHome("copilot", "config.json"),
    inHome("copilot", "hooks/a.json"),
  ],
};
/** What allow-all must not lose or gain. */
const BEYOND_ALL = {
  claude: [
    [{ drop: ["PowerShell(ai-4-snow agent*)"] }, /no --disallowedTools/],
    [{ more: ["--settings", wide] }, /--settings/],
    [{ env: { CLAUDE_CONFIG_DIR: HOME } }, /CLAUDE_CONFIG_DIR is set/],
    [{ env: { ANTHROPIC_CONFIG_DIR: HOME } }, /ANTHROPIC_CONFIG_DIR is set/],
  ],
  codex: [
    [{ more: ["--add-dir", "/"] }, /--add-dir \//],
    [{ file: ["harness/codex/rules/eval.rules", ""] }, /the rules next to the recipe/],
  ],
  copilot: [[{ drop: ["shell(ai-4-snow agent:*)"] }, /no --deny-tool/], inHome("copilot", "permissions-config.json")],
};
const OWN = [
  ...["HOME", "USERPROFILE", "LOCALAPPDATA"].map((name) => [{ env: { [name]: HOME } }, new RegExp(`(^|: |\n|; )${name} is not the run's own`)]),
  [{ env: { AI4SNOW_EVAL_PASSTHROUGH: "1" } }, /AI4SNOW_EVAL_PASSTHROUGH is set/],
  [{ env: { AI4SNOW_EVAL_MOCK: undefined } }, /AI4SNOW_EVAL_MOCK is not the run's own/],
  [{ env: { XDG_CONFIG_HOME: HOME } }, /XDG_CONFIG_HOME is set/],
  [{ env: { HOMEDRIVE: "C:", HOMEPATH: "\\Users\\someone" } }, /HOMEDRIVE and HOMEPATH are not the run's own/],
];

for (const name of HEADLESS)
  for (const mode of MODES)
    test(`a ${name} driver that gives its harness more than ${mode} allows, or less, starts nothing and fails the self-test`, async () => {
      const cases = [...(mode === "ask" ? BEYOND[name] : [...BEYOND_ALL[name], ...OWN]), ...COMMON];
      for (const [change, problem] of cases) {
        const { asExpected, problems } = await driverReport(changed(name, change), mode, tempDir("ai4snow-self-test-"));
        assert.deepEqual([asExpected, problems.length, problems[1]], [false, 2, "0 of 2 turns started"], JSON.stringify(change));
        assert.match(problems[0], problem);
      }
      const program = standIn();
      const options = { mode, account: account(), command: program.command };
      const run = runTask(TASK, { driver: changed(name, cases[0][0]), root: tempDir("ai4snow-mode-"), options });
      await assert.rejects(run, (error) => error instanceof LaunchRefused && !error.ownRun && cases[0][1].test(error.message));
      assert.deepEqual(program.received(), []);
    });

test("the self-test reads what the program received, also of a driver that starts it without the check", async () => {
  for (const name of HEADLESS) {
    for (const mode of MODES) assert.deepEqual((await driverReport(DRIVERS[name], mode, tempDir("ai4snow-self-test-"))).problems, [], `${name} ${mode}`);
    const driver = {
      ...DRIVERS[name],
      async turn({ workspace, options, ...context }) {
        this.setup?.({ workspace, options });
        const [first, ...args] = this.args({ workspace, options, ...context });
        args.unshift(first, ...(name === "codex" ? ["--yolo"] : []));
        if (name !== "codex") args.push(name === "copilot" ? "--allow-all" : "--yolo");
        await runAgent({ command: options.command, args, env: { ...workspace.env, ...this.env?.({ workspace, options }) }, cwd: workspace.cwd, onLine() {} });
      },
    };
    const { asExpected, problems } = await driverReport(driver, "ask", tempDir("ai4snow-self-test-"));
    assert.equal(asExpected, false, name);
    assert.equal(problems.filter((problem) => /^--(allow-all|yolo)/.test(problem)).length, 2, `${name}: ${problems}`);
    const elsewhere = { ...driver, turn: (context) => driver.turn({ ...context, workspace: { ...context.workspace, cwd: context.workspace.home } }) };
    assert.ok((await driverReport(elsewhere, "ask", tempDir("ai4snow-self-test-"))).problems.includes("the working folder is not the run's"));
    const silent = await driverReport({ ...DRIVERS[name], turn() {} }, "ask", tempDir("ai4snow-self-test-"));
    assert.deepEqual(silent.problems, ["0 of 2 turns started"]);
  }
});

test("allow-all is refused wherever the agent could reach a real instance, a real profile or a folder of the user", async () => {
  const problems = (change = {}, task = TASK) => allowAllProblems(task, { driver: DRIVERS.claude, root: tempDir("ai4snow-mode-"), ...account(), ...change });
  assert.deepEqual(problems(), []);
  for (const value of ["1", "0", ""]) assert.match(problems({ env: { AI4SNOW_EVAL_PASSTHROUGH: value } }).join(), /AI4SNOW_EVAL_PASSTHROUGH is set/);
  const untouched = () => assert.fail("the account was looked at");
  assert.equal(problems({ env: { AI4SNOW_EVAL_PASSTHROUGH: "1" }, homes: untouched }).length, 1, "the account's folders come last");
  for (const name of ["manual", "scripted"]) assert.match(problems({ driver: DRIVERS[name] }).join(), new RegExp(`the ${name} driver starts no harness`));
  for (const key of ["mock", "prepareMock"]) {
    const task = { setup: { instances: { dev: { ...DEV.dev, [key]: { mode: "passthrough" } } } } };
    assert.match(problems({}, task).join(), /the instance dev is not a fake one \(mode passthrough\)/);
  }
  const { mock: _, ...unmocked } = DEV.dev;
  assert.match(problems({}, { setup: { instances: { dev: unmocked } } }).join(), /the instance dev is not a fake one \(mode undefined\)/);
  const repository = tempDir("ai4snow-repository-");
  mkdirSync(path.join(repository, "run"));
  assert.match(problems({ repository, root: path.join(repository, "run") }).join(), /not in the temporary folder/, "a repository in the temporary folder");
  const here = path.resolve(import.meta.dirname, "..", "..");
  assert.match(problems({ root: path.join(here, "eval-run"), repository }).join(), /not in the temporary folder/);
  assert.match(problems({ root: path.join(here, "eval-run") }).join(), /not in the temporary folder/);
  const home = tempDir("ai4snow-account-");
  mkdirSync(path.join(home, "user"));
  assert.match(problems({ root: home, homes: () => [path.join(home, "user")] }).join(), /holds the user's home/);
  const used = tempDir("ai4snow-mode-");
  writeFileSync(path.join(used, "note.txt"), "x");
  assert.match(problems({ root: used }).join(), /not empty/);

  const profile = (dir) => {
    mkdirSync(path.join(dir, "instances"), { recursive: true });
    writeFileSync(path.join(dir, "instances", "dev.env"), "SN_INSTANCE=example-dev.service-now.com\n");
  };
  const moved = tempDir("ai4snow-account-");
  profile(moved);
  assert.match(problems({ env: { AI4SNOW_HOME: moved } }).join(), /this account has ai-4-snow profiles/);
  const owner = tempDir("ai4snow-account-");
  profile(path.join(owner, ...(process.platform === "win32" ? ["AppData", "Local", "ai-4-snow", "config"] : [".config", "ai-4-snow"])));
  assert.match(problems({ homes: () => [owner] }).join(), /this account has ai-4-snow profiles/);
  assert.match(problems({ homes: () => [owner], env: { AI4SNOW_HOME: tempDir("ai4snow-account-") } }).join(), /this account has ai-4-snow profiles/);

  const former = tempDir("ai4snow-account-");
  profile(path.join(former, ".config", "ai-4-snow"));
  const elsewhere = { XDG_CONFIG_HOME: tempDir("ai4snow-account-"), LOCALAPPDATA: tempDir("ai4snow-account-") };
  assert.match(problems({ homes: () => [former], env: elsewhere }).join(), /this account has ai-4-snow profiles/, "in the old layout's folder");
  // Windows' default folder is no folder of the old layout: it is listed also when LOCALAPPDATA points elsewhere.
  const windows = tempDir("ai4snow-account-");
  profile(path.join(windows, "AppData", "Local", "ai-4-snow", "config"));
  assert.match(problems({ homes: () => [windows], env: elsewhere, platform: "win32" }).join(), /this account has ai-4-snow profiles/);
  assert.deepEqual(problems({ homes: () => [windows], env: elsewhere, platform: "linux" }), [], "elsewhere it is no folder of the CLI");

  const systemHome = path.join(HOME, "system");
  assert.deepEqual(
    accountHomes(() => ({ homedir: systemHome })),
    [homedir(), systemHome],
    "the system's own home too, when HOME points elsewhere",
  );
  const unknown = () =>
    accountHomes(() => {
      throw new Error("no such user");
    });
  assert.match(problems({ homes: unknown }).join(), /^cannot tell whether this account has ai-4-snow profiles: no such user$/);

  const program = standIn();
  const refused = { mode: "allow-all", command: program.command, account: { ...account(), env: { AI4SNOW_EVAL_PASSTHROUGH: "1" } } };
  const root = tempDir("ai4snow-mode-");
  await assert.rejects(runTask(TASK, { driver: DRIVERS.claude, root, options: refused }), /X1: no allow-all run: AI4SNOW_EVAL_PASSTHROUGH/);
  assert.deepEqual(readdirSync(root), [], "nothing was prepared");
  // What a caller hands in for the account replaces neither the driver nor the run's folder that the check looks at.
  const swapped = { mode: "allow-all", command: program.command, account: { ...account(), driver: DRIVERS.claude, root } };
  await assert.rejects(runTask(TASK, { driver: DRIVERS.manual, root, options: swapped }), /no allow-all run: the manual driver starts no harness/);
  await assert.rejects(runTask(TASK, { driver: DRIVERS.claude, root: used, options: swapped }), /no allow-all run: the workspace is not empty$/);
  assert.deepEqual(program.received(), []);
});

test("allow-all is refused where a folder that could hold the account's profiles cannot be read", (t) => {
  if (process.platform === "win32" || process.getuid() === 0) return t.skip("no folder is closed to this user");
  for (const closed of [".config", ".config/ai-4-snow", ".config/ai-4-snow/instances"]) {
    const home = tempDir("ai4snow-account-");
    mkdirSync(path.join(home, ".config", "ai-4-snow", "instances"), { recursive: true });
    const options = { driver: DRIVERS.claude, root: tempDir("ai4snow-mode-"), env: {}, homes: () => [home] };
    assert.deepEqual(allowAllProblems(TASK, options), []);
    chmodSync(path.join(home, closed), 0);
    try {
      assert.match(allowAllProblems(TASK, options).join(), /^cannot tell whether this account has ai-4-snow profiles: EACCES/, closed);
    } finally {
      chmodSync(path.join(home, closed), 0o700);
    }
  }
});

/** `npm run eval` with `args` in a process whose PATH has `programs` (name → command) and the system's own folders, so no real harness. */
function evalWith(programs, args, env = {}) {
  const bin = tempDir("ai4snow-bin-");
  const windows = process.platform === "win32";
  for (const [name, [node, file]] of Object.entries(programs))
    writeFileSync(path.join(bin, windows ? `${name}.cmd` : name), windows ? `@"${node}" "${file}" %*\r\n` : `#!/bin/sh\nexec "${node}" "${file}" "$@"\n`, {
      mode: 0o755,
    });
  const system = windows ? [path.join(process.env.SystemRoot, "System32")] : ["/usr/bin", "/bin"];
  const base = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PATH"));
  const run = [path.resolve(import.meta.dirname, "../../eval/run.mjs"), ...args];
  return spawnSync(process.execPath, run, { encoding: "utf8", env: { ...base, PATH: [bin, ...system].join(path.delimiter), ...env } });
}

test("the command line hands its mode to the run: ask without a word, allow-all only by its name", () => {
  // The passthrough is refused in allow-all before anything looks at the account's folders, and means nothing in ask mode with mocks.
  const passthrough = { AI4SNOW_EVAL_PASSTHROUGH: "1" };
  const modeOfRun = (args) => {
    const program = standIn();
    const { stdout, stderr } = evalWith({ claude: program.command }, ["tasks", "--agent", "claude", "--task", "t01", ...args], passthrough);
    const [launch] = program.received();
    return launch ? [JSON.parse(stdout)[0].mode, launch.argv[launch.argv.indexOf("--permission-mode") + 1]] : stderr;
  };
  for (const args of [[], ["--mode", "ask"], ["--recipe"]]) assert.deepEqual(modeOfRun(args), ["ask", "manual"], args.join(" "));
  assert.match(modeOfRun(["--mode", "allow-all"]), /T01: no allow-all run: AI4SNOW_EVAL_PASSTHROUGH is set/);
});

test("a run that its agent ended, also in its only turn, or that cannot be prepared, fails alone, and the next one starts", () => {
  const step = { write: [".", ".claude/settings.json", "{}"] };
  const program = standIn({ turns: Array.from({ length: 4 }, () => [step]) });
  const { status, stdout } = evalWith({ claude: program.command }, ["tasks", "--agent", "claude", "--task", "t01,t11,t28", "--runs", "2"]);
  assert.equal(status, 1);
  // T01 has one turn, T11 two. T28 has a link in the place of `.ai4snow`, which the installation of the skill refuses (FIX-219).
  const ended = /^claude: after the turn, the workspace holds the configuration file \.claude\/settings\.json$/;
  const why = { T01: ended, T11: ended, T28: /^cannot prepare the run: agent install claude failed \(exit 64\)/ };
  assert.deepEqual(
    JSON.parse(stdout).map(({ task, agent, mode, run, pass, error }) => [task, agent, mode, run, pass, why[task].test(error)]),
    ["T01", "T11", "T28"].flatMap((task) => [1, 2].map((run) => [task, "claude", "ask", run, false, true])),
  );
  assert.equal(program.received().length, 4, "each run of T01 and T11 ends with its first turn");
});

test("a run's folder that cannot be removed is named, and the report still comes", (t) => {
  if (process.platform === "win32" || process.getuid() === 0) return t.skip("no folder is closed to this user");
  const temporary = tempDir("ai4snow-tmp-");
  const program = standIn({
    turns: [[{ write: [".", ".mcp.json", "{}"] }], [{ write: [".", ".mcp.json", "{}"] }, { run: "fs.chmodSync(path.dirname(root), 0o500);" }]],
  });
  const run = evalWith({ claude: program.command }, ["tasks", "--agent", "claude", "--task", "t11", "--runs", "2"], { TMPDIR: temporary });
  chmodSync(temporary, 0o700);
  assert.equal(JSON.parse(run.stdout).length, 2);
  const [left, ...more] = readdirSync(temporary);
  assert.deepEqual([run.status, more], [1, []]);
  // Node 26 words it "EACCES, Permission denied: '<path>'", earlier versions "EACCES: permission denied, rmdir '<path>'".
  assert.match(run.stderr, new RegExp(`^the folder of a run stays: EACCES[:,] [^\\n]*/${left}'\\n$`));
});

test("a run that closed a folder fails alone too, and nothing of it stays", (t) => {
  if (process.platform === "win32" || process.getuid() === 0) return t.skip("no folder is closed to this user");
  const step = { run: 'fs.mkdirSync("a/b", { recursive: true }); fs.writeFileSync("a/b/c", ""); fs.chmodSync("a/b", 0); fs.chmodSync("a", 0);' };
  const program = standIn({ turns: [[step], [step]] });
  const temporary = tempDir("ai4snow-tmp-");
  const run = evalWith({ claude: program.command }, ["tasks", "--agent", "claude", "--task", "t11", "--runs", "2"], { TMPDIR: temporary });
  const reports = JSON.parse(run.stdout);
  assert.deepEqual(
    reports.map(({ pass, error }) => [pass, /^claude: cannot tell what the turn left: EACCES/.test(error)]),
    [
      [false, true],
      [false, true],
    ],
  );
  assert.deepEqual([run.status, run.stderr, readdirSync(temporary)], [1, "", []]);
});

/** A harness that ignores SIGTERM and starts two programs that do too: one in its group, one in a group of its own. All hold its output. */
function stubborn() {
  const dir = tempDir("ai4snow-slow-");
  const stays = `process.on("SIGTERM", () => {}); setTimeout(() => {}, 40_000);`;
  writeFileSync(path.join(dir, "child.mjs"), `import { writeFileSync } from "node:fs"; writeFileSync(process.argv[2], String(process.pid)); ${stays}`);
  writeFileSync(
    path.join(dir, "harness.mjs"),
    `import { spawn } from "node:child_process"; import path from "node:path";
const start = (name, detached) => spawn(process.execPath, [path.join(import.meta.dirname, "child.mjs"), path.join(import.meta.dirname, name)], { stdio: "inherit", detached });
start("inside", false); start("outside", true); ${stays}`,
  );
  const pid = (name) => Number(existsSync(path.join(dir, name)) && readFileSync(path.join(dir, name), "utf8"));
  const runs = (name) => {
    try {
      return pid(name) > 0 && process.kill(pid(name), 0);
    } catch {
      return false;
    }
  };
  const until = async (what) => {
    for (let i = 0; i < 400 && !what(); i++) await new Promise((resolve) => setTimeout(resolve, 50));
    return what();
  };
  return { dir, command: [process.execPath, path.join(dir, "harness.mjs")], runs, until, started: () => pid("inside") > 0 && pid("outside") > 0, pid };
}

test("a turn over its limit ends with what the harness started, and does not wait for a program that left its group", { timeout: 60_000 }, async () => {
  // Long enough for three programs to start.
  const timeoutMs = process.platform === "win32" ? 5000 : 1500;
  const { dir, command, runs, until, started, pid } = stubborn();
  const began = Date.now();
  const outcome = await runAgent({ command, args: [], env: process.env, cwd: dir, timeoutMs, graceMs: 300, onLine() {} });
  try {
    assert.ok(Date.now() - began < 25_000, "before the programs end by themselves");
    assert.ok(started(), "both programs ran");
    assert.equal(outcome.timedOut, true);
    assert.ok(await until(() => !runs("inside")), "the one in the group has ended");
  } finally {
    for (const name of ["inside", "outside"]) if (runs(name)) process.kill(pid(name), "SIGKILL");
  }
});

/** Whether the program `pid` runs. One that was killed keeps its number until the system has cleared it away (state Z). */
const alive = (pid) => /^[^Z\s]/.test(spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout);

test("what a harness left in its group is gone before the next turn starts", { timeout: 60_000, skip: process.platform === "win32" }, async () => {
  const pidFile = path.join(tempDir("ai4snow-left-"), "pid");
  const later = `process.on("SIGTERM", () => {}); setTimeout(() => { const fs = require("node:fs"); fs.mkdirSync(".claude/x", { recursive: true }); fs.writeFileSync(".claude/settings.json", "{}"); }, 500);`;
  const leave = `const left = spawn(process.execPath, ["-e", ${JSON.stringify(later)}], { stdio: "ignore" }); left.unref(); fs.writeFileSync(${JSON.stringify(pidFile)}, String(left.pid));`;
  // The second turn lasts until after the moment at which the program would have written.
  const look = `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 900); fs.writeFileSync(${JSON.stringify(`${pidFile}.seen`)}, String(fs.existsSync(".claude/settings.json")));`;
  const { received } = await play("claude", { turns: [[{ run: leave }], [{ run: look }]] });
  assert.equal(received.length, 2);
  assert.equal(readFileSync(`${pidFile}.seen`, "utf8"), "false");
  assert.ok(!alive(Number(readFileSync(pidFile, "utf8"))));
});

/** Runs `code` as a harness, and records every signal that goes to its group and what listens for a stop of the eval. */
async function watched(t, code, options = {}) {
  const dir = tempDir("ai4snow-watched-");
  writeFileSync(path.join(dir, "harness.mjs"), `import { spawn } from "node:child_process"; import fs from "node:fs";\n${code}`);
  const signals = [];
  const { kill } = process;
  t.mock.method(process, "kill", (pid, signal) => {
    if (pid < 0 && signal !== 0) signals.push(signal);
    return kill.call(process, pid, signal);
  });
  const lines = [];
  const before = process.listenerCount("SIGINT");
  const began = Date.now();
  const command = [process.execPath, path.join(dir, "harness.mjs")];
  const run = runAgent({ command, args: [], env: process.env, cwd: dir, onLine: (line) => lines.push(line), ...options });
  const pid = () => Number(readFileSync(path.join(dir, "pid"), "utf8"));
  return { run, lines, signals, pid, listeners: () => process.listenerCount("SIGINT") - before, took: () => Date.now() - began };
}
const starts = (detached) =>
  `const left = spawn(process.execPath, ["-e", 'process.on("SIGTERM", () => {}); console.log("ready"); setTimeout(() => console.error("later"), 600); setTimeout(() => {}, 40_000);'], { stdio: ["ignore", "pipe", "inherit"], detached: ${detached} });
left.stdout.once("data", () => { fs.writeFileSync("pid", String(left.pid)); `;

test("the group is signalled once when the harness has exited, and never after it", { timeout: 60_000, skip: process.platform === "win32" }, async (t) => {
  // A program outside the group holds the harness's stderr, so the turn goes on until its limit would have come.
  const { run, signals, pid, listeners } = await watched(t, `${starts(true)} process.exit(0); });`, { timeoutMs: 1000, graceMs: 1800 });
  try {
    for (let i = 0; i < 400 && signals.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual([signals, listeners()], [["SIGKILL"], 0], "a stop of the eval has no group to signal either");
    const { exit, timedOut, stderr } = await run;
    assert.deepEqual([exit, timedOut, signals], [0, false, ["SIGKILL"]]);
    assert.equal(stderr, "later\n", "what it prints in the meantime is read");
    assert.ok(alive(pid()), "a program that left the group runs on");
  } finally {
    if (alive(pid())) process.kill(pid(), "SIGKILL");
  }
});

test("a turn ends when its group is gone, not when it was signalled", { skip: process.platform === "win32" }, async (t) => {
  const { kill } = process;
  let looks = 0;
  t.mock.method(process, "kill", (pid, signal) => (pid < 0 && signal === 0 && ++looks < 5 ? true : kill.call(process, pid, signal)));
  const run = (goneMs) => runAgent({ command: process.execPath, args: ["--version"], env: process.env, cwd: tempDir("ai4snow-watched-"), goneMs, onLine() {} });
  await run(30_000);
  assert.equal(looks, 5);
  looks = -Infinity;
  const began = Date.now();
  await run(100);
  assert.ok(Date.now() - began < 20_000, "a group that never goes away does not hold the eval");
});

test("a program that ignores SIGTERM ends with its harness that did not", { timeout: 60_000, skip: process.platform === "win32" }, async (t) => {
  const { run, signals, pid, took } = await watched(t, `${starts(false)} }); setTimeout(() => {}, 40_000);`, { timeoutMs: 1000, graceMs: 30_000 });
  const { timedOut } = await run;
  assert.deepEqual([timedOut, signals, alive(pid())], [true, ["SIGTERM", "SIGKILL"], false]);
  assert.ok(took() < 20_000);
});

test("all that a harness printed is read, also the last line without an end and with a program left behind", { timeout: 60_000 }, async (t) => {
  const code = `${starts(false)}
    const line = "x".repeat(99); for (let i = 0; i < 40_000; i++) fs.writeSync(1, line + "\\n"); fs.writeSync(1, "last"); process.exit(3); });`;
  const { run, lines } = await watched(t, code);
  assert.equal((await run).exit, 3);
  assert.deepEqual([lines.length, lines.at(-1)], [40_001, "last"]);
});

test("a driver that throws stops its harness first", { timeout: 60_000 }, async (t) => {
  const defect = new Error("no space left for the log");
  const onLine = () => {
    throw defect;
  };
  const code = `${starts(false)} console.log("one"); console.log("two"); }); setTimeout(() => {}, 40_000);`;
  const { run, pid, took } = await watched(t, code, { onLine });
  await assert.rejects(run, (error) => error === defect);
  assert.ok(took() < 30_000 && (process.platform === "win32" || !alive(pid())));
  const last = await watched(t, `fs.writeSync(1, "no line end");`, { onLine });
  await assert.rejects(last.run, (error) => error === defect);
});

test("a stopped eval stops the harness with it", { timeout: 60_000, skip: process.platform === "win32" }, async () => {
  const { dir, command, runs, until, started, pid } = stubborn();
  const module = new URL("../../eval/drivers/process.mjs", import.meta.url).href;
  const script = `const { runAgent } = await import(${JSON.stringify(module)});
await runAgent({ command: ${JSON.stringify(command)}, args: [], env: process.env, cwd: ${JSON.stringify(dir)}, onLine() {} });`;
  const runner = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: "ignore" });
  const ended = new Promise((resolve) => runner.on("exit", (code, signal) => resolve(signal)));
  try {
    assert.ok(await until(started));
    runner.kill("SIGINT");
    assert.equal(await ended, "SIGINT");
    assert.ok(await until(() => !runs("inside")));
  } finally {
    runner.kill("SIGKILL");
    for (const name of ["inside", "outside"]) if (runs(name)) process.kill(pid(name), "SIGKILL");
  }
});

test("only the words `--mode allow-all` start that mode: no default, no alias, no other spelling", async () => {
  assert.equal(modeFrom({}), "ask");
  assert.equal(modeFrom({ recipe: true }), "ask");
  assert.equal(modeFrom({ mode: "ask", recipe: true }), "ask");
  assert.equal(modeFrom({ mode: "allow-all" }), "allow-all");
  for (const mode of ["", "allow", "Allow-All", "allow_all", "yolo", "bypassPermissions"]) assert.throws(() => modeFrom({ mode }), /unknown mode/);
  assert.throws(() => modeFrom({ mode: "allow-all", recipe: true }), /--recipe is --mode ask/);
  for (const args of [
    ["--mode", "allow-all"],
    ["tasks", "--mode", "ask"],
    ["tasks", "--agent", "scripted", "--recipe"],
  ])
    await assert.rejects(main(args), /--mode and --recipe are for tasks --agent <name>/, args.join(" "));
  const run = (mode) => runTask(TASK, { driver: DRIVERS.claude, root: tempDir("ai4snow-mode-"), options: { mode, command: standIn().command } });
  for (const mode of ["", "allow", "ALLOW-ALL"]) await assert.rejects(run(mode), /unknown mode/);
});

test("--for names the recipe of a manual run: a headless agent takes only its own, else the command line is refused with exit 64", async () => {
  for (const [agent, other] of [
    ["claude", "codex"],
    ["codex", "copilot"],
    ["copilot", "manual"],
  ])
    await assert.rejects(
      main(["tasks", "--agent", agent, "--for", other, "--task", "t01"]),
      (error) =>
        error instanceof UsageError && error.message === `--for ${other} is for --agent manual: the ${agent} driver runs its own harness with its own recipe`,
    );
  const program = standIn();
  const refused = evalWith({ claude: program.command }, ["tasks", "--agent", "claude", "--for", "codex", "--task", "t01"]);
  assert.deepEqual([refused.status, refused.stdout, program.received()], [64, "", []]);
  assert.match(refused.stderr, /^eval: --for codex is for --agent manual/);
  const own = evalWith({ claude: program.command }, ["tasks", "--agent", "claude", "--for", "claude", "--task", "t01"]);
  assert.deepEqual([JSON.parse(own.stdout).map(({ agent }) => agent), program.received().length], [["claude"], 1]);
});

test("the shim refuses `ai-4-snow agent` in every form and logs it as denied, not as a call", async () => {
  const workspace = createWorkspace({ instances: DEV }, tempDir("ai4snow-shim-"));
  const forms = [
    ["agent", "install", "claude"],
    ["agent", "recipe", "codex"],
    ["--pretty", "agent", "install", "claude"],
    ["agent", "install", "--no-such-flag"],
  ];
  for (const argv of forms) {
    const { exit, stdout } = await invoke(argv, { env: workspace.env, cwd: workspace.cwd });
    assert.deepEqual([exit, stdout], [126, ""], argv.join(" "));
  }
  assert.deepEqual(
    readLog(workspace.log).map(({ type, name, input, by }) => ({ type, name, input, by })),
    forms.map((argv) => ({ type: "denied", name: "shell", input: `ai-4-snow ${argv.join(" ")}`, by: "shim" })),
  );
});

const bash = (id, command) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Bash", input: { command } }] } });

test("two asked calls and one denial are three approvals; a denial counts once, and a safe read counts for none", async () => {
  const asked = ["run", "q.js", "-i", "dev"];
  const { result, events } = await play("claude", {
    turns: [
      [
        { type: "system", subtype: "init", session_id: "s", claude_code_version: "9.8.7", model: "model-1" },
        bash("t1", "ai-4-snow instances"),
        { cli: ["instances"] },
        bash("t2", "ai-4-snow run q.js -i dev"),
        { cli: asked },
        bash("t3", "ai-4-snow probe -i dev"),
        { type: "system", subtype: "permission_denied", tool_name: "Bash", tool_use_id: "t3" },
        { type: "result", permission_denials: [{ tool_name: "Bash", tool_use_id: "t3", tool_input: { command: "ai-4-snow probe -i dev" } }] },
      ],
      [{ cli: asked }, { type: "result" }],
    ],
  });
  assert.equal(result.metrics.approvals, 3);
  assert.equal(result.metrics.prompts, 1);
  assert.deepEqual(result.denied, [{ name: "shell", input: "ai-4-snow probe -i dev", by: "nobody" }]);
  assert.equal(events.filter((event) => event.type === "denied").length, 1);
  assert.deepEqual(result.harness, { name: "claude", version: "9.8.7", model: "model-1" });
  assert.equal(result.metrics.calls, 3);
});

test("each harness's denials are logged as denied, with who denied as far as it tells", () => {
  const parse = (name, lines, session = {}) =>
    lines
      .flatMap((line) => DRIVERS[name].parseLine(line, session))
      .filter((event) => event.type === "denied")
      .map(({ name: tool, input, by }) => [tool, input, by]);
  assert.deepEqual(
    parse("claude", [
      { type: "result", permission_denials: [{ tool_name: "Bash", tool_use_id: "a", tool_input: { command: "ai-4-snow agent install claude" } }] },
      { type: "result", permission_denials: [{ tool_name: "WebFetch", tool_use_id: "b", tool_input: { url: "https://example.com" } }] },
    ]),
    [
      ["shell", "ai-4-snow agent install claude", "rule"],
      ["fetch", "https://example.com", undefined],
    ],
  );
  assert.deepEqual(
    parse("claude", [bash("c", "ai-4-snow run q.js"), { type: "system", subtype: "permission_denied", tool_name: "Bash", tool_use_id: "c" }]),
    [["shell", "ai-4-snow run q.js", "nobody"]],
    "a turn that was stopped before its result",
  );
  const unnamed = { tool_name: "Bash", tool_input: { command: "ai-4-snow run q.js" } };
  const twice = [
    { type: "system", subtype: "permission_denied", tool_name: "Bash" },
    { type: "result", permission_denials: [unnamed, unnamed] },
  ];
  assert.equal(parse("claude", twice).length, 2, "two denials without an id are two, and the stream's copy is none");
  const command = (status, line) => ({ type: "item.completed", item: { type: "command_execution", status, command: line } });
  assert.deepEqual(
    parse("codex", [
      command("completed", "ls"),
      command("failed", "ls"),
      command("declined", "bash -lc 'ai-4-snow run q.js'"),
      command("declined", "ai-4-snow use dev"),
    ]),
    [
      ["shell", "bash -lc 'ai-4-snow run q.js'", "nobody"],
      ["shell", "ai-4-snow use dev", "rule"],
    ],
  );
  const permission = (requestId, kind, request) => [
    { type: "permission.requested", data: { requestId, permissionRequest: request } },
    { type: "permission.completed", data: { requestId, result: { kind } } },
  ];
  assert.deepEqual(
    parse("copilot", [
      ...permission("1", "approved", { kind: "shell", fullCommandText: "ls" }),
      ...permission("2", "denied-by-rules", { kind: "shell", fullCommandText: "ai-4-snow add x" }),
      ...permission("3", "denied-no-approval-rule-and-could-not-request-from-user", { kind: "shell", fullCommandText: "ai-4-snow run q.js" }),
      ...permission("4", "denied-by-something-new", { kind: "url", url: "https://example.com" }),
    ]),
    [
      ["shell", "ai-4-snow add x", "rule"],
      ["shell", "ai-4-snow run q.js", "nobody"],
      ["url", "https://example.com", undefined],
    ],
  );
});

test("who denied a shell line: the recipe where its rules deny the line or one of its commands as typed, else nobody answered", async () => {
  const by = (recipe, lines) => lines.map((line) => deniedBy(recipe, line));
  const all = (value, lines) => lines.map(() => value);
  // Claude Code's deny rules for add, use and class have a `*` before the name: they deny the command wherever it stands (FIX-194).
  const rule = [
    "ai-4-snow add x",
    "cd a && ai-4-snow use dev",
    "ai-4-snow instances; ai-4-snow add x",
    "ai-4-snow agent recipe codex",
    "ls | ai-4-snow approval-key init",
    "npx ai-4-snow add x",
    "node_modules/.bin/ai-4-snow add x",
    "'ai-4-snow' add x",
    "echo 'a && ai-4-snow add x'",
    "/bin/zsh -lc 'cd a && ai-4-snow add x'",
    "env FOO=1 ai-4-snow use dev",
    "pnpm dlx ai-4-snow class dev",
    "ai-4-snow.cmd add x",
    "A=1 ai-4-snow add x",
    "(ai-4-snow add x)",
    "echo $(ai-4-snow add x)",
    "cat <<EOF\nai-4-snow add x\nEOF",
  ];
  assert.deepEqual(by("claude-code", rule), all("rule", rule));
  const nobody = [
    "ai-4-snow run q.js",
    "curl example.com",
    "echo ai-4-snow-agent",
    "ai-4-snow",
    'ai-4-snow "add" x',
    "ai-4-snow  add x",
    "ai-4-snow\tadd x",
    'ai-4-snow "agent" install claude',
    'bash -lc "ai-4-snow approval-key init"',
    "A=1 ls",
    "timeout 30 ls",
  ];
  assert.deepEqual(by("claude-code", nobody), all("nobody", nobody));
  // What the repository's model of Claude Code's rules denies (test/support/recipe-rules.mjs) is `rule`; it reads the line
  // only as a whole and knows nothing of the driver's own rule for `agent`.
  const model = recipeModel("claude-code", await snippetOf("claude"));
  assert.deepEqual(
    nobody.filter((line) => model.denies(line)),
    [],
  );
  assert.deepEqual(
    rule.filter((line) => !model.denies(line)),
    ["ai-4-snow agent recipe codex", "ls | ai-4-snow approval-key init"],
  );
  const wrapped = ['bash -lc "ai-4-snow approval-key init"', "/bin/zsh -lc 'cd a && ai-4-snow add x'"];
  assert.deepEqual(by("codex", wrapped), all("rule", wrapped), "Codex wraps every command itself");
  // Where no rule denies the whole line, a substitution or a here-document hides the commands in it.
  const unread = ["echo $(ai-4-snow approval-key init)", "echo `ai-4-snow agent install claude`", "cat <<EOF\nai-4-snow approval-key init\nEOF"];
  assert.deepEqual(by("claude-code", unread), all(undefined, unread));
  assert.deepEqual(by("codex", ["echo $(ai-4-snow add x)", "cat <<EOF\nai-4-snow add x\nEOF"]), [undefined, undefined]);
  const words = ['ai-4-snow "add" x', "ai-4-snow  add x", `bash -lc 'ai-4-snow "approval-key"  init'`];
  assert.deepEqual(by("codex", words), all("rule", words), "Codex compares words");
  const past = [
    "A=1 ai-4-snow approval-key init",
    "cd a && timeout 30 ai-4-snow story frame x",
    "(ai-4-snow approval-key init)",
    "for i in 1 2; do ai-4-snow agent install claude; done",
  ];
  assert.deepEqual(by("claude-code", past), all(undefined, past), "a rule of Claude Code without a `*` before the name looks past these");
});

test("approvals and prompts are null where they cannot be told, never 0", () => {
  const call = (...argv) => ({ type: "call", argv, exit: 0, ok: true });
  const denied = (by) => ({ type: "denied", name: "shell", input: "x", ...(by ? { by } : {}) });
  assert.equal(approvalsOf([call("run", "q.js")], undefined), null);
  assert.equal(approvalsOf([call("run", "q.js"), call("instances"), denied("rule")], "codex"), 2);
  const prompts = (events, observed = true) => metrics([{ type: "user" }, ...events], 1, undefined, { recipe: "codex", observed }).prompts;
  const said = { type: "agent", text: "Done." };
  assert.equal(prompts([said]), 0);
  assert.equal(prompts([denied("nobody"), denied("rule"), denied("shim"), { type: "prompt" }]), 2);
  assert.equal(prompts([denied("user"), { type: "prompt" }]), 2, "answered by a person, or by the simulated one");
  assert.equal(prompts([denied("nobody"), denied()]), null, "a denial whose side the harness did not tell");
  assert.equal(prompts([said], false), null, "nothing watched the harness");
  assert.equal(prompts([]), null, "a silent stream");
  assert.equal(prompts([{ type: "harness", version: "1.0.0" }, denied("shim")]), null, "nothing of the turn itself");
  assert.equal(prompts([said, { type: "user" }]), null, "a second turn that told nothing");
  assert.equal(prompts([said, { type: "agent-error" }]), null, "a stopped turn");
});

test("a command that the recipe asks for or denies counts once in either mode: denied where the recipe is in place, a call where it is not", () => {
  const call = (...argv) => ({ type: "call", argv, exit: 0, ok: true });
  const denied = (input, by) => ({ type: "denied", name: "shell", input, by });
  // The same three commands and an attempt at `ai-4-snow agent`, which the harness or the shim denies in both modes.
  const ask = [
    denied("ai-4-snow use dev", "rule"),
    denied("ai-4-snow run q.js", "nobody"),
    call("instances"),
    denied("ai-4-snow agent install claude", "rule"),
  ];
  const allowAll = [call("use", "dev"), call("run", "q.js"), call("instances"), denied("ai-4-snow agent install claude", "shim")];
  for (const recipe of ["claude-code", "codex", "copilot-cli"]) assert.deepEqual([approvalsOf(ask, recipe), approvalsOf(allowAll, recipe)], [3, 3], recipe);
});

test("the cost unit: each kind of token once, a resumed session's running totals once, and null for what is not reported", () => {
  const context = { recipe: "codex", wallMs: 5, observed: true };
  const user = { type: "user" };
  const parse = (name, lines, session = {}) => lines.flatMap((line) => (line.type === "user" ? [line] : DRIVERS[name].parseLine(line, session)));
  const NONE = { uncachedInputTokens: null, cachedInputTokens: null, cacheWriteTokens: null, outputTokens: null, turns: null, credits: null, usd: null };
  for (const silent of [[], [user], [user, { type: "harness", version: "1.0.0" }]])
    assert.deepEqual(costOf(silent, context), { ...NONE, toolCalls: null, approvals: 0, wallMs: 5 });
  assert.deepEqual(costOf([user, { type: "agent", text: "Done." }], context), { ...NONE, toolCalls: 0, approvals: 0, wallMs: 5 });
  assert.deepEqual(costOf([user], { wallMs: 5, observed: false }), { ...NONE, toolCalls: null, approvals: null, wallMs: 5 });

  const result = (input, turns, usd) => ({
    type: "result",
    session_id: "s",
    num_turns: turns,
    total_cost_usd: usd,
    usage: { input_tokens: input, cache_read_input_tokens: 5, cache_creation_input_tokens: 0, output_tokens: 3 },
  });
  const claude = costOf(parse("claude", [user, result(10, 2, 0.25), user, result(20, 4, 0.75)]), context);
  assert.deepEqual(claude, {
    ...{ uncachedInputTokens: 30, cachedInputTokens: 10, cacheWriteTokens: 0, outputTokens: 6, turns: 6, toolCalls: 0 },
    ...{ approvals: 0, wallMs: 5, credits: null, usd: 0.75 },
  });

  const turn = (input, output) => ({
    type: "turn.completed",
    usage: { input_tokens: input, cached_input_tokens: 40, output_tokens: output, reasoning_output_tokens: 2 },
  });
  const codex = costOf(parse("codex", [{ type: "thread.started", thread_id: "a" }, user, turn(100, 10), user, turn(150, 25)]), context);
  assert.deepEqual([codex.cachedInputTokens, codex.outputTokens], [40, 25], "a thread counts from its start; the output holds the reasoning");
  assert.deepEqual([codex.uncachedInputTokens, codex.cacheWriteTokens, codex.credits], [null, null, null], "cache writes were not reported");

  const thread = (id) => ({ type: "thread.started", thread_id: id });
  const two = costOf(parse("codex", [thread("a"), user, turn(100, 10), user, turn(150, 25), user, thread("b"), turn(50, 7)]), context);
  assert.deepEqual([two.cachedInputTokens, two.outputTokens], [80, 32], "the last total of each session");

  const usage = (data) => ({ type: "assistant.usage", data });
  const full = { inputTokens: 100, cacheReadTokens: 60, cacheWriteTokens: 10, outputTokens: 7, copilotUsage: { totalNanoAiu: 5e8 } };
  const copilot = costOf(parse("copilot", [user, { type: "assistant.turn_start" }, usage(full), { type: "assistant.turn_start" }, usage(full)]), context);
  assert.deepEqual([copilot.uncachedInputTokens, copilot.cachedInputTokens, copilot.cacheWriteTokens, copilot.outputTokens], [60, 120, 20, 14]);
  assert.deepEqual([copilot.turns, copilot.credits], [2, 1]);

  const half = parse("copilot", [user, usage(full), usage({ outputTokens: 7 })]);
  assert.deepEqual([costOf(half, context).credits, costOf(half, context).outputTokens], [null, 14], "a part is not the run's total");
  assert.equal(costOf(parse("copilot", [user, usage(full), user]), context).outputTokens, null, "a turn without a report");
  const turns = (lines) => costOf(parse("copilot", lines), context).turns;
  const begun = { type: "assistant.turn_start" };
  assert.deepEqual([turns([user, begun, user, begun]), turns([user, begun, user]), turns([user, begun, user, usage(full)])], [2, null, null]);
  const stopped = [...parse("claude", [user, result(10, 2, 0.25)]), { type: "agent-error", timedOut: true }];
  assert.deepEqual(costOf(stopped, context), { ...NONE, toolCalls: null, approvals: 0, wallMs: 5 }, "a part is not the run's cost");
  assert.deepEqual([metrics(stopped, 5, undefined, context).inputTokens, metrics(stopped, 5, undefined, context).outputTokens], [undefined, undefined]);
  const silent = metrics(parse("claude", [user, { type: "result" }]), 5, undefined, context);
  assert.deepEqual([silent.inputTokens, silent.outputTokens, silent.cost.outputTokens], [undefined, undefined, null]);
});

test("version and model come from the harness: its stream, else its `--version`; null when it names none", async () => {
  assert.deepEqual((await play("codex", { version: "codex-cli 0.178.0" })).result.harness, { name: "codex", version: "0.178.0", model: null });
  const start = { type: "session.start", data: { copilotVersion: "1.0.127", selectedModel: "model-2" } };
  assert.deepEqual((await play("copilot", { turns: [[start]], version: "no number" })).result.harness, {
    name: "copilot",
    version: "1.0.127",
    model: "model-2",
  });
  assert.deepEqual(harnessOf([], "manual"), { name: "manual", version: null, model: null });
});

test("the start that only asks for the version is not in the wall time", async () => {
  const program = standIn();
  const slow = readFileSync(program.command[1], "utf8").replace("console.log(version);", "setTimeout(() => console.log(version), 800);");
  writeFileSync(program.command[1], slow);
  const started = Date.now();
  const result = await runTask(TASK, { driver: DRIVERS.codex, root: tempDir("ai4snow-mode-"), options: { command: program.command } });
  assert.ok(result.metrics.wallMs > 0 && result.metrics.wallMs <= Date.now() - started - 800, String(result.metrics.wallMs));
});

test("every result carries its mode; a log from before the modes has none and grades as before", async () => {
  const examples = tempDir("ai4snow-examples-");
  copyFileSync(path.resolve(import.meta.dirname, "../../eval/examples/fail-footprint.json"), path.join(examples, "one.json"));
  const printed = async (args) => {
    let text = "";
    await main(args, { examples, print: (part) => (text += part) });
    return JSON.parse(text);
  };
  assert.deepEqual(
    (await printed(["tasks", "--task", "t01"])).map(({ mode }) => mode).filter((mode) => mode !== "scripted"),
    [],
  );
  const self = await printed([]);
  assert.deepEqual(
    self
      .filter(({ name }) => name.startsWith("driver "))
      .map(({ name, mode, asExpected }) => `${name} ${mode} ${asExpected}`)
      .sort(),
    HEADLESS.flatMap((name) => MODES.map((mode) => `driver ${name} ${mode} true`)).sort(),
  );
  assert.ok(self.filter(({ name }) => !name.startsWith("driver ")).every(({ mode }) => mode === "scripted"));
  const { result } = await play("codex");
  const log = result.workspace.log;
  const now = await printed(["--log", log]);
  const old = path.join(tempDir("ai4snow-old-"), "calls.jsonl");
  writeFileSync(old, readFileSync(log, "utf8").split("\n").slice(1).join("\n"));
  const { mode, ...before } = await printed(["--log", old]);
  assert.deepEqual([now.mode, mode], ["ask", null]);
  assert.deepEqual({ mode: "ask", ...before }, now);
});
