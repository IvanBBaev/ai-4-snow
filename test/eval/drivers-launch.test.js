// B-418, what each mode starts a harness with: the ask and allow-all launches, the user's environment, the evaluator's credentials, and
// the drivers that the self-test refuses (split from drivers.test.js so a test file stays under the time it may take on Windows Node 22.13.0).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DRIVERS, MODES, driverReport, runTask } from "../../eval/drivers/index.mjs";
import { LaunchRefused } from "../../eval/drivers/process.mjs";
import { dropShadowed, harnessEnv } from "../../eval/lib/launch.mjs";
import { modeOf } from "../../eval/lib/session.mjs";
import { tempDir } from "../support/tmp.mjs";
import { HEADLESS, HOME, PLANTED, TASK, account, play, snippetOf, standIn } from "../support/eval-drivers.mjs";

const recipeFlags = (snippet) => [...snippet.matchAll(/--(?:allow|deny)-tool|"([^"]*)"/g)].map(([word, quoted]) => quoted ?? word);

test("ask is the default mode: each harness receives the published recipe, the file tools and the denial of `agent`, nothing else", async () => {
  const claude = await play("claude");
  const settings = path.join(claude.root, "harness", "claude-settings.json");
  // The configuration of the eval's MCP server for Claude Code's prompts (FIX-276), outside the run's folder.
  const mcpConfig = claude.received[0].argv[claude.received[0].argv.indexOf("--mcp-config") + 1];
  const claudeArgs = [
    ...["-p", "Go.", "--output-format", "stream-json", "--verbose", "--setting-sources", "project", "--strict-mcp-config"],
    ...["--permission-mode", "manual", "--settings", settings, "--allowedTools", "Read", "Write", "Edit", "Glob", "Grep", "Skill"],
    ...["--disallowedTools", "Bash(ai-4-snow agent*)", "PowerShell(ai-4-snow agent*)"],
    ...["--mcp-config", mcpConfig, "--permission-prompt-tool", "mcp__ai4snow-eval__permission_prompt", "--add-dir", claude.root],
  ];
  assert.deepEqual(claude.received[0].argv, claudeArgs);
  assert.equal(claude.received[0].settings, await snippetOf("claude"));

  const copilot = await play("copilot");
  assert.deepEqual(copilot.received[0].argv, [
    ...["-p", "Go.", "--output-format", "json", ...recipeFlags(await snippetOf("copilot")), "--allow-tool", "write"],
    ...["--deny-tool", "shell(ai-4-snow agent:*)", "--add-dir", copilot.root, "--no-ask-user", "--no-auto-update"],
    ...["--usage-output-file", path.join(copilot.root, "harness", "copilot-usage", "turn-1.json")],
  ]);
  assert.ok(copilot.received[1].argv.includes(path.join(copilot.root, "harness", "copilot-usage", "turn-2.json")), "a file per turn");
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
  assert.deepEqual(
    [claude, copilot, codex].map(({ events }) => events[0].prompts),
    ["permission-prompt-tool", undefined, undefined],
    "only Claude Code has a channel for its prompts",
  );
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
    [{ drop: ["--usage-output-file"] }, /no --usage-output-file/],
    [{ more: ["--usage-output-file", "/usage.json"] }, /--usage-output-file \/usage\.json/],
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
