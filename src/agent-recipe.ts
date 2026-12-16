// `agent recipe <agent>` (B-404): prints the auto-approve snippet for one agent harness, in that
// harness's own format, for a person to paste into its settings. ai-4-snow never edits agent
// settings itself. Tier "safe-read" (R-09): only commands that never reach an instance or change
// local setup run without a prompt (`kb`, `instances`, `guide`, `scratch`, which only creates the
// `.ai4snow/` folder (B-415), and `check` of a script in the
// `.ai4snow/` scratch folder where the harness can match that path and exclude the write flags,
// B-251, OD-37); `run`, `probe` and `discover` ask, `add` and `use` are denied. `check` elsewhere
// asks: it reads the file it is given. An auto-approved command makes no request, prints no
// content of files outside `.ai4snow/` and writes nothing outside it (R-09 as OD-37 amends it).
// `run` is never auto-approved until read-only is enforced by the server (OD-07, B-222).
// The person's commands, `story frame`, `story approve` and `approval-key` (OD-52 I4-Q7), are
// denied wherever the harness can deny, and a deny wins over every ask and allow rule (B-919);
// the CLI refuses anything before those prefixes (exit 64), so no order of the arguments slips
// past a prefix rule (npx, a path, another case of the name or shell quoting do: the GAPS of
// parser-vectors.test.js). VS Code can only keep them from being auto-approved, Cursor cannot
// deny at all, and Copilot CLI's two-word deny patterns are unverified: their limits say so.
// OD-14 is decided: Copilot CLI and Claude Code gate 1.0, Codex and Copilot in VS Code get a smoke
// test. No agent has passed those eval gates yet, so every recipe is "untested" until B-432 runs
// them. docs/agents.md carries the same snippets.
// No limit claims that a form no rule matches asks (B-435): Claude Code starts in auto mode, whose
// classifier may run such a form without a prompt, so its recipe asks explicitly for global flags
// first, ai-4-snow.cmd, npx and check of stdin or of an absolute, home, variable or ./ path, and every
// rule for a command or a flag that reaches an instance or writes has a twin that matches the name
// anywhere in the command line (FIX-163), and the person's setup commands are denied with the command
// word right after the name, its closing quote, npm exec's `--` or a shim (FIX-194); the limits on
// harness modes cite the vendor page and the version checked.

import { UsageError } from "./errors.js";

export const RECIPE_AGENTS = ["claude-code", "copilot-vscode", "copilot-cli", "copilot-coding-agent", "codex", "cursor", "gemini-cli"] as const;
export type RecipeAgent = (typeof RECIPE_AGENTS)[number];

export interface RecipeOutput {
  v: 1;
  command: "agent recipe";
  ok: true;
  agent: RecipeAgent;
  name: string;
  /** "untested" until the release's eval gates pass for the agent (B-432, OD-14); "unsupported" is final. */
  status: "untested" | "unsupported";
  /** The ai-4-snow commands the snippet runs without a prompt. */
  approve: string[];
  /** The snippet's native format; absent for an unsupported agent. */
  format?: "json" | "toml" | "starlark" | "shell";
  /** Where the snippet goes. */
  file?: string;
  snippet?: string;
  limits: string[];
}

/** Commands that never reach an instance and never change local setup. */
const READ = ["kb", "instances", "guide", "scratch"];
/** Commands that reach an instance or change local files: always a prompt. */
const ASK = ["run", "probe", "discover", "history", "migrate", "agent"];
/** Instance setup is for a person in their own terminal (R-02). */
const DENY = ["add", "use", "class"];
/** The same commands in the limit of a harness that cannot deny them. */
const SETUP_LIMIT = `${DENY.join(", ")}, `;
/** The person's own commands (OD-52 I4-Q7): denied wherever the harness can deny (B-919). */
const PERSON = ["story frame", "story approve", "approval-key"];
const PERSON_MESSAGE = "A person runs this in their own terminal.";
const personLimit = (agent: string, instead: string, unverified = false, also = ""): string =>
  `${agent} ${unverified ? "may not deny" : "cannot deny"} ai-4-snow ${also}story frame, story approve or approval-key: they are the person's commands, which the person runs in their own terminal; ${instead}.`;
/**
 * Flags that make a command a write or override a guard (R-09). `--allow` also covers the
 * protected-instance flag, which no agent-facing text spells out.
 */
const WRITE_FLAGS = ["write", "force", "allow"];
/**
 * A script in the scratch folder, as a regular expression: `.ai4snow/` then path segments that do
 * not start with a dot (so no `..`), of letters, digits, `_`, `-` and `.`. `slash` is `/` or, in a
 * `/regex/` literal, `\/`. The CLI also refuses a `.ai4snow/` path that leaves the folder (B-251).
 */
const scratchPath = (slash: string): string => `\\.ai4snow(${slash}[\\w-][\\w.-]*)+`;
const CHECK_LIMIT =
  "check runs without a prompt only for a script in the .ai4snow/ scratch folder. No rule approves any other path, since check reads that file, and the harness's mode decides it.";

/** Default folders of the profiles, the history key and the history (paths.ts) as home-relative paths. */
const SECRET_DIRS = {
  posixConfig: "~/.config/ai-4-snow",
  posixHistory: "~/.local/share/ai-4-snow/history",
  winConfig: "~/AppData/Local/ai-4-snow/config",
  winHistory: "~/AppData/Local/ai-4-snow/data/history",
};

/** The vendor pages the limits on harness modes rest on, and the harness version they were checked at (B-435). */
const CLAUDE_CODE_DOCS = "code.claude.com/docs/en/permission-modes and /permissions, checked at Claude Code 2.1.348";
const COPILOT_CLI_DOCS =
  "docs.github.com/en/copilot/how-tos/copilot-cli/use-copilot-cli/allowing-tools and /use-autopilot-mode, checked at Copilot CLI 1.0.127";

const COMMON_LIMITS = [
  "Untested until B-432 runs the release's eval gates: OD-14 decided that Copilot CLI and Claude Code gate 1.0, and that Codex and Copilot in VS Code get a smoke test.",
  "No recipe approves run: read-only is not enforced by the instance yet (OD-07, B-222). Read each script before you approve it; approve a write only when you asked for it.",
  "Invoke exactly as `ai-4-snow <command>`. A form that no rule of the snippet names (a path to the binary, a wrapper script, and npx, ai-4-snow.cmd or global flags before the command where the snippet has no rule for them) is left to the harness's mode, and a mode that approves everything runs it without a prompt.",
  "Cloud, CI and unattended agents: personal developer instances (PDIs) or disposable development instances only, never a protected profile (R-24).",
];

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function claudeCode(): Omit<RecipeOutput, "v" | "command" | "ok" | "agent"> {
  const tools = ["Bash", "PowerShell"];
  const rules = (patterns: string[]): string[] => tools.flatMap((tool) => patterns.map((pattern) => `${tool}(${pattern})`));
  const settings = {
    permissions: {
      allow: rules([
        "ai-4-snow kb *",
        "ai-4-snow instances",
        "ai-4-snow instances *",
        "ai-4-snow guide",
        "ai-4-snow guide *",
        "ai-4-snow scratch",
        "ai-4-snow check .ai4snow/*",
      ]),
      ask: rules([
        ...WRITE_FLAGS.map((flag) => `ai-4-snow * --${flag}*`),
        "ai-4-snow check *..*",
        // B-435: in auto mode a form no rule matches goes to a classifier. These name check of stdin, an option first,
        // an absolute, home, variable or ./ path (none shadows the allow rule), then global flags first, the .cmd shim and npx.
        "ai-4-snow check",
        "ai-4-snow check -*",
        "ai-4-snow check /*",
        "ai-4-snow check ./*",
        "ai-4-snow check ~*",
        "ai-4-snow check $*",
        ...ASK.map((command) => `ai-4-snow ${command}*`),
        "ai-4-snow -*",
        "ai-4-snow.cmd*",
        "npx ai-4-snow*",
        "npx -* ai-4-snow*",
        // FIX-163: twins with a `*` before the name, which match wherever it stands (a path to the binary, npm exec,
        // pnpm dlx, bunx, env, sh -c); a command word only whole or right after the name, so `kb table discovery_schedule`
        // stays approved.
        ...WRITE_FLAGS.map((flag) => `*ai-4-snow* --${flag}*`),
        "*ai-4-snow* check *..*",
        ...ASK.flatMap((command) => [`*ai-4-snow* ${command} *`, `*ai-4-snow* ${command}`, `*ai-4-snow ${command}*`]),
        // FIX-194: global flags first wherever the name or a quote that closes it stands, and npm exec's `--`; the .cmd and
        // .ps1 shims wherever they stand; a second space or a version after the name (no allow-listed form has any of them).
        "*ai-4-snow -*",
        `*ai-4-snow" -*`,
        "*ai-4-snow' -*",
        "*ai-4-snow.cmd*",
        "*ai-4-snow.ps1*",
        "*ai-4-snow  *",
        `*ai-4-snow"  *`,
        "*ai-4-snow'  *",
        "*ai-4-snow@*",
      ]),
      deny: [
        ...rules([...DENY, ...PERSON].map((command) => `ai-4-snow ${command}*`)),
        // FIX-194: the person's setup commands with the command word right after the name, wherever it stands (a path to
        // the binary, env, pnpm dlx, bunx, npx, sh -c), after a quote that closes the name or its path, after npm exec's
        // `--` and after the .cmd and .ps1 shims. No `*` stands between the name and the command word: it would deny an
        // allow-listed `kb find class`.
        ...rules(
          DENY.flatMap((command) => [
            `*ai-4-snow ${command}*`,
            `*ai-4-snow" ${command}*`,
            `*ai-4-snow' ${command}*`,
            `*ai-4-snow -- ${command}*`,
            `*ai-4-snow.cmd ${command}*`,
            `*ai-4-snow.ps1 ${command}*`,
          ]),
        ),
        `Read(${SECRET_DIRS.posixConfig}/instances/**)`,
        `Read(${SECRET_DIRS.posixConfig}/history.key)`,
        `Edit(${SECRET_DIRS.posixConfig}/**)`,
        `Read(${SECRET_DIRS.posixHistory}/**)`,
        `Read(${SECRET_DIRS.winConfig}/instances/**)`,
        `Read(${SECRET_DIRS.winConfig}/history.key)`,
        `Edit(${SECRET_DIRS.winConfig}/**)`,
        `Read(${SECRET_DIRS.winHistory}/**)`,
      ],
    },
  };
  return {
    name: "Claude Code",
    status: "untested",
    approve: [...READ, "check"],
    format: "json",
    file: "~/.claude/settings.json (merge into its permissions; a repository's .claude/settings.json works too)",
    snippet: json(settings),
    limits: [
      ...COMMON_LIMITS,
      `Claude Code starts in auto mode from 2.1.283: a classifier, not you, decides a command that no rule matches and may run it without a prompt, while no mode runs a command that an ask rule matches without asking (${CLAUDE_CODE_DOCS}). So the snippet has ask rules for global flags before the command (also wherever the name or a quote that closes it stands, and after npm exec's --), ai-4-snow.cmd and ai-4-snow.ps1 wherever they stand, a second space or a version after the name, and npx too, and each ask rule for run, probe, discover, history, migrate, agent, a check path with .. and the write flags has twins with a * before the name, which a pattern may have at its start, so that they match wherever ai-4-snow stands in the command line: after a path to the binary, npm exec, pnpm dlx, bunx or env, or inside sh -c. A form that hides the name or the command word (a variable that holds either, text built inside sh -c, an alias or a wrapper script under another name), shell quoting of the command word or of a flag, a tab and, in the Bash tool on macOS or Windows, another letter case of the name can still escape every rule, and in auto mode the classifier decides them.`,
      `The deny rules for add, use and class match the command word only when one space separates it from the name, from a quote that closes the name or its path, from ai-4-snow.cmd or ai-4-snow.ps1, or from the -- of npm exec after the unquoted name (${CLAUDE_CODE_DOCS}): after a path to the binary, env, pnpm dlx, bunx or npx and inside sh -c too. Global flags before the command, a second space, a version after the name, a quote with anything else after it and a quoted path to a shim escape them, and an ask rule prompts instead. node with a path into the package, a form that hides the name or the command word, shell quoting of the command word, a tab and another letter case in the Bash tool escape them and, for these three commands, every other rule too. Because a * stands before the name, a command whose text holds the name, one space and one of these words is denied too: a grep for it, a commit message, or a git -C whose path ends in ai-4-snow, followed by add.`,
      `In any session that can write, set permissions.disableBypassPermissionsMode to "disable": in bypassPermissions mode only the deny and ask rules hold, and every other command runs without a prompt (${CLAUDE_CODE_DOCS}).`,
      "Rules are evaluated deny > ask > allow, so check with a write flag or a .. in its path asks. Bash and PowerShell rules are separate; the snippet has both.",
      "check runs without a prompt only for a script in the .ai4snow/ scratch folder; check reads the file it is given. Written as ai-4-snow check, its ask rules cover stdin, an option before the path and an absolute, home, variable or ./ path; in any form they cover a .. in the path and a write flag that is not quoted. Any other path (a relative one such as q.js or .env, a Windows drive path, or a path after a path to the binary, npm exec, pnpm dlx, bunx, env or sh -c) matches no rule, so the mode decides it, and in auto mode the classifier may run it without a prompt.",
      "ai-4-snow.cmd asks for every command, kb included: where PowerShell's execution policy blocks the npm shim, the Bash tool runs ai-4-snow without it.",
      "The Read and Edit denials cover the default folders; adjust them when AI4SNOW_HOME, AI4SNOW_CONFIG, AI4SNOW_DATA or XDG_* move the folders.",
      "The Bash tool stops a command after 120 s by default; keep --timeout below it (the guide says 90).",
    ],
  };
}

function copilotVscode(): Omit<RecipeOutput, "v" | "command" | "ok" | "agent"> {
  const settings = {
    "chat.tools.terminal.autoApprove": {
      [`/^ai-4-snow(\\.cmd)? (${READ.join("|")})\\b/`]: true,
      [`/^ai-4-snow(\\.cmd)? check ${scratchPath("\\/")}(\\s|$)/`]: true,
      [`/^(npx )?ai-4-snow(\\.cmd)? (${[...ASK, ...DENY].join("|")})\\b/`]: false,
      [`/^(npx )?ai-4-snow(\\.cmd)? (story (frame|approve)|approval-key)\\b/`]: false,
      [`/ --(${WRITE_FLAGS.join("|")})\\b/`]: { approve: false, matchCommandLine: true },
    },
  };
  return {
    name: "GitHub Copilot in VS Code (agent mode)",
    status: "untested",
    approve: [...READ, "check"],
    format: "json",
    file: "VS Code User settings.json (workspace settings are ignored for these rules)",
    snippet: json(settings),
    limits: [
      ...COMMON_LIMITS,
      "Rules apply to each sub-command of a command line; the write-flag rule checks the whole line, so check with a write flag asks.",
      CHECK_LIMIT,
      "VS Code cannot deny reads of single folders to the agent: the guide forbids reading the profiles, the history and the history key, and nothing enforces it.",
      personLimit("VS Code", "the recipe only keeps them from being auto-approved", false, SETUP_LIMIT),
      "The terminal is a pty: always pass a script file to run, never stdin.",
      "Never turn on chat.tools.global.autoApprove: it approves run as well.",
    ],
  };
}

function copilotCli(): Omit<RecipeOutput, "v" | "command" | "ok" | "agent"> {
  const allow = ["shell(ai-4-snow kb:*)", "shell(ai-4-snow instances)", "shell(ai-4-snow guide)", "shell(ai-4-snow guide glide)", "shell(ai-4-snow scratch)"];
  const deny = [...DENY, ...PERSON].map((command) => `shell(ai-4-snow ${command}:*)`);
  const snippet = `copilot ${[...allow.map((rule) => `--allow-tool "${rule}"`), ...deny.map((rule) => `--deny-tool "${rule}"`)].join(" ")}\n`;
  return {
    name: "GitHub Copilot CLI",
    status: "untested",
    approve: [...READ],
    format: "shell",
    file: "the copilot command line (bash, zsh, PowerShell or cmd.exe); the flags last for that session",
    snippet,
    limits: [
      ...COMMON_LIMITS,
      "Copilot CLI matches command prefixes and cannot exclude a flag, so check is not auto-approved (it accepts write flags) and run is never allowed.",
      "Whether sub-command patterns work for binaries other than git and gh is unverified; if kb still asks, approve per call rather than allowing all of ai-4-snow.",
      `Never choose, for ai-4-snow, the prompt's approval for the rest of the session, a "don't ask again" approval for the repository or folder (saved in ~/.copilot/permissions-config.json), allow-all (--allow-all-tools, --allow-all or --yolo, /permissions allow-all, /yolo), assisted permissions (/permissions assisted, --assisted-approval) or Autopilot mode: each removes the prompt, and then only the deny rules hold, which win over every approval (${COPILOT_CLI_DOCS}).`,
      personLimit(
        "Copilot CLI",
        "the snippet denies them, but whether a pattern of two words matches a binary other than git or gh is unverified, and where it does not, the session's approval mode decides them: never choose one that removes the prompt for ai-4-snow",
        true,
      ),
    ],
  };
}

function copilotCodingAgent(): Omit<RecipeOutput, "v" | "command" | "ok" | "agent"> {
  return {
    name: "GitHub Copilot coding agent (cloud)",
    status: "unsupported",
    approve: [],
    limits: [
      "Not supported (R-24): it runs on a GitHub Actions runner that has no instance profile and usually no route to the instance, and anyone who can write an issue or a comment can steer it.",
      "ai-4-snow refuses protected instances when CI or GITHUB_ACTIONS is set.",
      "Other cloud and unattended agents: personal developer instances (PDIs) or disposable development instances only, with credentials in a GitHub Environment with required reviewers.",
    ],
  };
}

function codex(): Omit<RecipeOutput, "v" | "command" | "ok" | "agent"> {
  const rule = (pattern: unknown[], decision: string, justification: string): string =>
    `prefix_rule(pattern = ${JSON.stringify(pattern).replace(/,/g, ", ")}, decision = ${JSON.stringify(decision)}, justification = ${JSON.stringify(justification)})`;
  const snippet = [
    "# ai-4-snow: knowledge and listing run without a prompt; everything that reaches an instance asks.",
    rule(["ai-4-snow", READ], "allow", "Local knowledge and the instance list; no instance is contacted."),
    rule(["ai-4-snow", ["check", ...ASK]], "prompt", "Reaches a ServiceNow instance, changes local files or accepts write flags."),
    rule(["npx", "ai-4-snow"], "prompt", "Invoke ai-4-snow directly."),
    rule(["ai-4-snow", DENY], "forbidden", "A person sets up instance profiles in their own terminal."),
    rule(["ai-4-snow", "story", ["frame", "approve"]], "forbidden", PERSON_MESSAGE),
    rule(["ai-4-snow", "approval-key"], "forbidden", PERSON_MESSAGE),
    "",
  ].join("\n");
  return {
    name: "OpenAI Codex (CLI and IDE)",
    status: "untested",
    approve: [...READ],
    format: "starlark",
    file: "~/.codex/rules/ai-4-snow.rules (test it with codex execpolicy check)",
    snippet,
    limits: [
      ...COMMON_LIMITS,
      "Codex rules match argument prefixes and cannot exclude a flag, so check is not auto-approved and run is never allowed.",
      "The workspace-write sandbox has no network and cannot write the ai-4-snow data folder: run, probe and discover fail there with exit 2 and need an approved escalation. Do not turn on network_access for this; the escalation is the approval.",
    ],
  };
}

function cursor(): Omit<RecipeOutput, "v" | "command" | "ok" | "agent"> {
  const settings = {
    terminalAllowlist: READ.map((command) => `ai-4-snow ${command}`),
    autoRun: {
      block_instructions: [
        `Any ai-4-snow command other than ${READ.map((command) => `ai-4-snow ${command}`).join(", ")}: it reaches a ServiceNow instance, changes local setup or carries a write flag.`,
        `Never run ${PERSON.map((command) => `ai-4-snow ${command}`).join(", ")}: they are the person's commands, which the person runs in their own terminal.`,
      ],
    },
  };
  return {
    name: "Cursor",
    status: "untested",
    approve: [...READ],
    format: "json",
    file: "~/.cursor/permissions.json",
    snippet: json(settings),
    limits: [
      ...COMMON_LIMITS,
      "terminalAllowlist in this file replaces the allowlist in the settings UI: copy your other entries into it.",
      "The allowlist matches prefixes and cannot exclude a flag, so check is not auto-approved and run is never allowed. The autoRun instructions only steer the Auto-review classifier; they are not enforcement.",
      "Cursor cannot deny reads of single folders to the agent: the guide forbids reading the profiles, the history and the history key, and nothing enforces it.",
      personLimit("Cursor", "the allowlist never approves them, and the autoRun instructions only steer the classifier", false, SETUP_LIMIT),
    ],
  };
}

function geminiCli(): Omit<RecipeOutput, "v" | "command" | "ok" | "agent"> {
  const value = (item: unknown): string => (Array.isArray(item) ? `[${item.map((entry) => JSON.stringify(entry)).join(", ")}]` : JSON.stringify(item));
  const rule = (fields: [string, unknown][]): string =>
    ["[[rule]]", 'toolName = "run_shell_command"', ...fields.map(([key, item]) => `${key} = ${value(item)}`)].join("\n");
  const snippet = [
    "# ai-4-snow: knowledge and listing run without a prompt; everything that reaches an instance asks.",
    rule([
      ["commandPrefix", ["ai-4-snow kb ", "ai-4-snow instances", "ai-4-snow guide", "ai-4-snow scratch"]],
      ["decision", "allow"],
      ["priority", 100],
    ]),
    "",
    rule([
      ["commandRegex", `ai-4-snow check ${scratchPath("/")}(\\s|"|$)`],
      ["decision", "allow"],
      ["priority", 100],
    ]),
    "",
    rule([
      ["commandRegex", `ai-4-snow .*--(${WRITE_FLAGS.join("|")})\\b`],
      ["decision", "ask_user"],
      ["priority", 200],
    ]),
    "",
    rule([
      ["commandPrefix", [...ASK.map((command) => `ai-4-snow ${command}`), "npx ai-4-snow"]],
      ["decision", "ask_user"],
      ["priority", 200],
    ]),
    "",
    rule([
      ["commandPrefix", DENY.map((command) => `ai-4-snow ${command}`)],
      ["decision", "deny"],
      ["priority", 300],
      ["denyMessage", "A person sets up instance profiles in their own terminal."],
    ]),
    "",
    rule([
      ["commandPrefix", PERSON.map((command) => `ai-4-snow ${command}`)],
      ["decision", "deny"],
      ["priority", 300],
      ["denyMessage", PERSON_MESSAGE],
    ]),
    "",
  ].join("\n");
  return {
    name: "Gemini CLI",
    status: "untested",
    approve: [...READ, "check"],
    format: "toml",
    file: "~/.gemini/policies/ai-4-snow.toml (user tier; workspace policies are not loaded)",
    snippet,
    limits: [
      ...COMMON_LIMITS,
      "The highest priority wins, so check with a write flag asks. In non-interactive mode ask_user means deny.",
      CHECK_LIMIT,
      "Gemini CLI asks before it activates a skill; ai-4-snow guide prints the same guide.",
    ],
  };
}

const RECIPES: Record<RecipeAgent, () => Omit<RecipeOutput, "v" | "command" | "ok" | "agent">> = {
  "claude-code": claudeCode,
  "copilot-vscode": copilotVscode,
  "copilot-cli": copilotCli,
  "copilot-coding-agent": copilotCodingAgent,
  codex,
  cursor,
  "gemini-cli": geminiCli,
};

/** Runs `agent recipe <agent>`; the arguments are those after "recipe". */
export function recipeCommand(args: string[], options: { user?: unknown; project?: unknown; "dry-run"?: unknown }): RecipeOutput {
  const hint = `ai-4-snow agent recipe <${RECIPE_AGENTS.join("|")}>`;
  if (options.user !== undefined || options.project !== undefined || options["dry-run"] !== undefined) {
    throw new UsageError("agent recipe takes no --user, --project or --dry-run; it only prints a snippet", hint);
  }
  const [agent, ...extra] = args;
  if (agent === undefined) throw new UsageError("agent recipe needs the agent", hint);
  if (extra.length) throw new UsageError("agent recipe takes one agent", hint);
  if (!(RECIPE_AGENTS as readonly string[]).includes(agent)) throw new UsageError(`unknown agent "${agent}"`, hint);
  const recipe = RECIPES[agent as RecipeAgent]();
  return { v: 1, command: "agent recipe", ok: true, agent: agent as RecipeAgent, ...recipe };
}
