// `agent recipe <agent>` (B-404): prints the auto-approve snippet for one agent harness, in that
// harness's own format, for a person to paste into its settings. ai-4-snow never edits agent
// settings itself. Tier "safe-read" (R-09): only commands that never reach an instance or change
// local setup run without a prompt (`kb`, `instances`, `guide`, `scratch`, which only creates the
// `.ai4snow/` folder (B-415), and `check` of a script in the
// `.ai4snow/` scratch folder where the harness can match that path and exclude the write flags,
// B-251, OD-37); `run`, `probe` and `discover` ask, `add` and `use` are denied. `check` elsewhere
// asks: it reads the file it is given. R-09 (OD-55):
//   "An auto-approved command makes no requests. It writes only into `.ai4snow/`, into the CLI's
//   own bounded derived caches in its data folder (registered and deleted by `forget`; at most 64
//   MB a build, oldest first; provisional) and into a story's stop state, which can only stop."
// The row indexes of a build are not counted in the 64 MB. On Windows, reading a file's access list creates a
// folder in the user's temp folder and removes it again.
// A row of the command registry (src/commands/index.ts) says which of these writes a command makes, its
// `writeClass`; a class outside APPROVABLE_WRITES is approved by no recipe (B-442). An approved command
// also prints no content of files outside `.ai4snow/` (OD-37).
// `run` is never auto-approved until read-only is enforced by the server (OD-07, B-222).
// The person's commands, `story frame`, `story approve` and `approval-key` (OD-52 I4-Q7), are
// denied wherever the harness can deny, and a deny wins over every ask and allow rule (B-919);
// the CLI refuses anything before those prefixes (exit 64), so no order of the arguments slips
// past a prefix rule (npx, a path, another case of the name or shell quoting do: the GAPS of
// parser-vectors.test.js; Claude Code's rules match the name wherever it stands, FIX-165). VS Code can only keep them from being auto-approved, Cursor cannot
// deny at all, and Copilot CLI's two-word deny patterns are not confirmed: their limits say so.
// OD-14 is decided: Copilot CLI and Claude Code gate 1.0, Codex and Copilot in VS Code get a smoke
// test. No agent has passed those eval gates yet, so every recipe is "untested" until B-432 runs
// them. docs/agents.md carries the same snippets.
// No limit claims that a form no rule matches asks (B-435): Claude Code starts in auto mode, whose
// classifier may run such a form without a prompt, so its recipe asks explicitly for global flags
// first, ai-4-snow.cmd, npx and check of stdin or of an absolute, home, variable or ./ path, and every
// rule for a command or a flag that reaches an instance or writes has a twin that matches the name
// anywhere in the command line (FIX-163), and the person's setup commands (FIX-194) and own commands
// (FIX-165) are denied with the command word right after the name, its closing quote, npm exec's `--`
// or a shim; the limits on harness modes cite the vendor page and the version checked.
// Each recipe also answers, from the rules its snippet is printed from, whether a command runs, asks
// or is denied (`recipeDecision` for the words after the name, `recipeLineDecision` for a command
// line as the agent typed it, B-418): the evals count a run's approvals and read its denials with them.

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

/** What a harness with its recipe in place does with a command: run it, ask the person first, or refuse it. */
export type RecipeDecision = "approve" | "ask" | "deny";

/** A recipe, and its rules' decision on a command: `line` as the agent types it, `words` the words the shell reads in it, the program first. */
type Recipe = Omit<RecipeOutput, "v" | "command" | "ok" | "agent"> & { decide: (line: string, words: readonly string[]) => RecipeDecision };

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

/** A Claude Code command rule: `*` is any text, and one `*` at the end after a space also matches the bare command. */
function claudeRule(pattern: string): RegExp {
  // The PowerShell all-streams operator starts with a literal star.
  const parts = pattern.split(/(?<!\\)\*/).map((part) => part.replace(/\\\*|[.+?^${}()|[\]\\]/g, (token) => (token === "\\*" ? token : "\\" + token)));
  const bare = parts.length === 2 && pattern.endsWith(" *");
  return new RegExp(bare ? `^${parts[0]?.slice(0, -1)}( .*)?$` : `^${parts.join(".*")}$`, "s");
}

function claudeCode(): Recipe {
  const tools = ["Bash", "PowerShell"];
  const rules = (patterns: string[]): string[] => tools.flatMap((tool) => patterns.map((pattern) => `${tool}(${pattern})`));
  const allow = [
    "ai-4-snow kb *",
    "ai-4-snow instances",
    "ai-4-snow instances *",
    "ai-4-snow guide",
    "ai-4-snow guide *",
    "ai-4-snow scratch",
    "ai-4-snow check .ai4snow/*",
  ];
  // FIX-313: Bash and PowerShell share these ask rules. See CLAUDE_CODE_DOCS
  // (https://code.claude.com/docs/en/permissions#wildcard-patterns, Claude Code 2.1.348).
  // Match immediately after the name so redirection after arguments leaves ordinary reads alone.
  const redirects = ["<", ">", "&>", "\\*>", ...Array.from("0123456789").flatMap((digit) => [digit + "<", digit + ">"])];
  const boundaries = ["", "'", '"'].flatMap((quote) => [...redirects, ")"].map((suffix) => "*ai-4-snow" + quote + suffix + "*"));
  const ask = [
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
    "*ai-4-snow.exe*",
    ...boundaries,
    "*ai-4-snow  *",
    `*ai-4-snow"  *`,
    "*ai-4-snow'  *",
    "*ai-4-snow@*",
    // FIX-165: a second space between story and its verb, which the deny rules for story frame and story approve do not
    // match (no allow-listed form has one).
    "*ai-4-snow story  *",
    `*ai-4-snow" story  *`,
    "*ai-4-snow' story  *",
  ];
  const deny = [...DENY, ...PERSON].map((command) => `ai-4-snow ${command}*`);
  // FIX-194: the person's setup commands, and FIX-165: the person's own commands, with the command word right after the
  // name, wherever it stands (a path to the binary, env, timeout, pnpm dlx, bunx, npx, sh -c), after a quote that closes
  // the name or its path, after npm exec's `--` and after the .cmd and .ps1 shims. No `*` stands between the name and the
  // command word: it would deny an allow-listed `kb find class`.
  const denyTwins = [...DENY, ...PERSON].flatMap((command) => [
    `*ai-4-snow ${command}*`,
    `*ai-4-snow" ${command}*`,
    `*ai-4-snow' ${command}*`,
    `*ai-4-snow -- ${command}*`,
    `*ai-4-snow.cmd ${command}*`,
    `*ai-4-snow.ps1 ${command}*`,
  ]);
  const hits = (patterns: string[], line: string): boolean => patterns.some((pattern) => claudeRule(pattern).test(line));
  const settings = {
    permissions: {
      allow: rules(allow),
      ask: rules(ask),
      deny: [
        ...rules(deny),
        ...rules(denyTwins),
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
    decide: (line) => (hits([...deny, ...denyTwins], line) ? "deny" : !hits(ask, line) && hits(allow, line) ? "approve" : "ask"),
    approve: [...READ, "check"],
    format: "json",
    file: "~/.claude/settings.json (merge into its permissions; a repository's .claude/settings.json works too)",
    snippet: json(settings),
    limits: [
      ...COMMON_LIMITS,
      `Claude Code starts in auto mode from 2.1.283: a classifier, not you, decides a command that no rule matches and may run it without a prompt, while no mode runs a command that an ask rule matches without asking (${CLAUDE_CODE_DOCS}). So the snippet has ask rules for global flags before the command (also wherever the name or a quote that closes it stands, and after npm exec's --), ai-4-snow.cmd and ai-4-snow.ps1 wherever they stand, a second space or a version after the name, a second space after story, and npx too, and each ask rule for run, probe, discover, history, migrate, agent, a check path with .. and the write flags has twins with a * before the name, which a pattern may have at its start, so that they match wherever ai-4-snow stands in the command line: after a path to the binary, npm exec, pnpm dlx, bunx or env, or inside sh -c. A form that hides the name or the command word (a variable that holds either, text built inside sh -c, an alias or a wrapper script under another name), shell quoting of the command word or of a flag, a tab and, in the Bash tool on macOS or Windows, another letter case of the name can still escape every rule, and in auto mode the classifier decides them.`,
      "In both tools the recipe asks for every command at ai-4-snow.exe, a closing parenthesis or a redirection immediately after the name or its closing quote, including otherwise approved reads. A redirection after the arguments does not trigger these rules. Single descriptor digits are covered. Multiple digits, whitespace before the operator and a redirection between story and its verb can still miss the rules. The literal star in PowerShell *> is modeled but unverified in the harness (" +
        CLAUDE_CODE_DOCS +
        ").",
      `The deny rules for add, use and class and for the person's commands, story frame, story approve and approval-key, match the command word only when one space separates it from the name, from a quote that closes the name or its path, from ai-4-snow.cmd or ai-4-snow.ps1, or from the -- of npm exec after the unquoted name, and story's verb only when one space separates it from story (${CLAUDE_CODE_DOCS}): after a path to the binary, env, timeout, pnpm dlx, bunx or npx and inside sh -c too. Global flags before the command, a second space, a version after the name, a quote followed by a flag and a quoted path to a shim escape them. The ask rules cover these specific forms, and a second space between story and its verb asks too. node with a path into the package, a form that hides the name or the command word, shell quoting of the command word or of story's verb, a tab and another letter case in the Bash tool escape them and, for these six commands, every other rule too. Because a * stands before the name, a command whose text holds the name, one space and one of these commands is denied too: a grep for it, a commit message, or a git -C whose path ends in ai-4-snow, followed by add.`,
      `In any session that can write, set permissions.disableBypassPermissionsMode to "disable": in bypassPermissions mode only the deny and ask rules hold, and every other command runs without a prompt (${CLAUDE_CODE_DOCS}).`,
      "Rules are evaluated deny > ask > allow, so check with a write flag or a .. in its path asks. Bash and PowerShell rules are separate; the snippet has both.",
      "check runs without a prompt only for a script in the .ai4snow/ scratch folder; check reads the file it is given. Written as ai-4-snow check, its ask rules cover stdin, an option before the path and an absolute, home, variable or ./ path; in any form they cover a .. in the path and a write flag that is not quoted. Any other path (a relative one such as q.js or .env, a Windows drive path, or a path after a path to the binary, npm exec, pnpm dlx, bunx, env or sh -c) matches no rule, so the mode decides it, and in auto mode the classifier may run it without a prompt.",
      "ai-4-snow.cmd asks for every command, kb included: where PowerShell's execution policy blocks the npm shim, the Bash tool runs ai-4-snow without it.",
      "The Read and Edit denials cover the default folders; adjust them when AI4SNOW_HOME, AI4SNOW_CONFIG, AI4SNOW_DATA or XDG_* move the folders.",
      "The Bash tool stops a command after 120 s by default; keep --timeout below it (the guide says 90).",
    ],
  };
}

function copilotVscode(): Recipe {
  const rules: Record<string, boolean | { approve: boolean; matchCommandLine: true }> = {
    [`/^ai-4-snow(\\.cmd)? (${READ.join("|")})\\b/`]: true,
    [`/^ai-4-snow(\\.cmd)? check ${scratchPath("\\/")}(\\s|$)/`]: true,
    [`/^(npx )?ai-4-snow(\\.cmd)? (${[...ASK, ...DENY].join("|")})\\b/`]: false,
    [`/^(npx )?ai-4-snow(\\.cmd)? (story (frame|approve)|approval-key)\\b/`]: false,
    [`/ --(${WRITE_FLAGS.join("|")})\\b/`]: { approve: false, matchCommandLine: true },
  };
  const hits = (line: string, approve: boolean): boolean =>
    Object.entries(rules).some(([key, rule]) => (typeof rule === "boolean" ? rule : rule.approve) === approve && new RegExp(key.slice(1, -1)).test(line));
  const settings = { "chat.tools.terminal.autoApprove": rules };
  return {
    name: "GitHub Copilot in VS Code (agent mode)",
    status: "untested",
    // VS Code cannot deny: what a rule refuses only keeps its prompt.
    decide: (line) => (!hits(line, false) && hits(line, true) ? "approve" : "ask"),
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

function copilotCli(): Recipe {
  const allow = ["ai-4-snow kb:*", "ai-4-snow instances", "ai-4-snow guide", "ai-4-snow guide:*", "ai-4-snow scratch"];
  const deny = [...DENY, ...PERSON].map((command) => `ai-4-snow ${command}:*`);
  const flags = [...allow.map((rule) => `--allow-tool "shell(${rule})"`), ...deny.map((rule) => `--deny-tool "shell(${rule})"`)];
  const snippet = `copilot ${flags.join(" ")}\n`;
  // `:*` is the command and anything after a space; any other pattern is the whole command.
  const hits = (rules: string[], line: string): boolean =>
    rules.some((rule) => line === rule.replace(/:\*$/, "") || (rule.endsWith(":*") && line.startsWith(`${rule.slice(0, -2)} `)));
  return {
    name: "GitHub Copilot CLI",
    status: "untested",
    decide: (line) => (hits(deny, line) ? "deny" : hits(allow, line) ? "approve" : "ask"),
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

function copilotCodingAgent(): Recipe {
  return {
    name: "GitHub Copilot coding agent (cloud)",
    status: "unsupported",
    decide: () => "ask",
    approve: [],
    limits: [
      "Not supported (R-24): it runs on a GitHub Actions runner that has no instance profile and usually no route to the instance, and anyone who can write an issue or a comment can steer it.",
      "ai-4-snow refuses protected instances when CI or GITHUB_ACTIONS is set.",
      "Other cloud and unattended agents: personal developer instances (PDIs) or disposable development instances only, with credentials in a GitHub Environment with required reviewers.",
    ],
  };
}

function codex(): Recipe {
  const rules: [pattern: (string | string[])[], decision: "allow" | "prompt" | "forbidden", justification: string][] = [
    [["ai-4-snow", READ], "allow", "Local knowledge and the instance list; no instance is contacted."],
    [["ai-4-snow", ["check", ...ASK]], "prompt", "Reaches a ServiceNow instance, changes local files or accepts write flags."],
    [["npx", "ai-4-snow"], "prompt", "Invoke ai-4-snow directly."],
    [["ai-4-snow", DENY], "forbidden", "A person sets up instance profiles in their own terminal."],
    [["ai-4-snow", "story", ["frame", "approve"]], "forbidden", PERSON_MESSAGE],
    [["ai-4-snow", "approval-key"], "forbidden", PERSON_MESSAGE],
  ];
  const snippet = [
    "# ai-4-snow: knowledge and listing run without a prompt; everything that reaches an instance asks.",
    ...rules.map(
      ([pattern, decision, justification]) =>
        `prefix_rule(pattern = ${JSON.stringify(pattern).replace(/,/g, ", ")}, decision = ${JSON.stringify(decision)}, justification = ${JSON.stringify(justification)})`,
    ),
    "",
  ].join("\n");
  /** The strictest rule whose words the command starts with; a command no rule names counts as one that asks. */
  const decide = (words: readonly string[]): RecipeDecision => {
    const decisions = rules.filter(([pattern]) => pattern.every((part, i) => [part].flat().includes(words[i] ?? ""))).map(([, decision]) => decision);
    return decisions.includes("forbidden") ? "deny" : decisions.length > 0 && !decisions.includes("prompt") ? "approve" : "ask";
  };
  return {
    name: "OpenAI Codex (CLI and IDE)",
    status: "untested",
    decide: (_line, words) => decide(words),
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

function cursor(): Recipe {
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
    // Cursor cannot deny; its allowlist approves a command by its prefix.
    decide: (line) => (settings.terminalAllowlist.some((entry) => line === entry || line.startsWith(`${entry} `)) ? "approve" : "ask"),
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

function geminiCli(): Recipe {
  const value = (item: unknown): string => (Array.isArray(item) ? `[${item.map((entry) => JSON.stringify(entry)).join(", ")}]` : JSON.stringify(item));
  type Match = { commandPrefix: string[] } | { commandRegex: string };
  const commands = (names: string[]): Match => ({ commandPrefix: names.map((name) => `ai-4-snow ${name}`) });
  const rules: (Match & { decision: "allow" | "ask_user" | "deny"; priority: number; denyMessage?: string })[] = [
    { ...commands(["kb ", "instances", "guide", "scratch"]), decision: "allow", priority: 100 },
    { commandRegex: `ai-4-snow check ${scratchPath("/")}(\\s|"|$)`, decision: "allow", priority: 100 },
    { commandRegex: `ai-4-snow .*--(${WRITE_FLAGS.join("|")})\\b`, decision: "ask_user", priority: 200 },
    { commandPrefix: [...ASK.map((command) => `ai-4-snow ${command}`), "npx ai-4-snow"], decision: "ask_user", priority: 200 },
    { ...commands(DENY), decision: "deny", priority: 300, denyMessage: "A person sets up instance profiles in their own terminal." },
    { ...commands(PERSON), decision: "deny", priority: 300, denyMessage: PERSON_MESSAGE },
  ];
  const snippet = [
    "# ai-4-snow: knowledge and listing run without a prompt; everything that reaches an instance asks.",
    ...rules.flatMap((rule) => ["[[rule]]", 'toolName = "run_shell_command"', ...Object.entries(rule).map(([key, item]) => `${key} = ${value(item)}`), ""]),
  ].join("\n");
  // A regular expression runs on the JSON form of the arguments, from the start of the command.
  const hits = (rule: Match, line: string): boolean =>
    "commandRegex" in rule
      ? new RegExp(`^\\{"command":"(?:${rule.commandRegex})`).test(JSON.stringify({ command: line }))
      : rule.commandPrefix.some((prefix) => line.startsWith(prefix));
  const decide = (line: string): RecipeDecision => {
    const decision = rules.filter((rule) => hits(rule, line)).sort((a, b) => b.priority - a.priority)[0]?.decision;
    return decision === "deny" ? "deny" : decision === "allow" ? "approve" : "ask";
  };
  return {
    name: "Gemini CLI",
    status: "untested",
    decide,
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

const RECIPES: Record<RecipeAgent, () => Recipe> = {
  "claude-code": claudeCode,
  "copilot-vscode": copilotVscode,
  "copilot-cli": copilotCli,
  "copilot-coding-agent": copilotCodingAgent,
  codex,
  cursor,
  "gemini-cli": geminiCli,
};

/** A word as an agent types it on a command line: in double quotes when it holds more than letters, digits and path signs. */
const typed = (word: string): string => (/^[\w@%+=:,./~-]+$/.test(word) ? word : `"${word.replace(/["\\$`]/g, "\\$&")}"`);

/** The words of a command line as the shell reads them: whatever stands between quotes is one word, without the quotes. */
const shellWords = (line: string): string[] =>
  (line.match(/(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s"'])+/g) ?? []).map((word) => word.replace(/^(["'])(.*)\1$/s, "$2"));

/**
 * What `agent`'s harness does with `ai-4-snow <argv>` when its published recipe is in place (B-418): the rules here are the
 * ones the snippet is printed from. A command no rule names asks. Nothing runs unasked in the unsupported coding agent.
 */
export function recipeDecision(agent: RecipeAgent, argv: readonly string[]): RecipeDecision {
  return RECIPES[agent]().decide(["ai-4-snow", ...argv.map(typed)].join(" "), ["ai-4-snow", ...argv]);
}

/**
 * The same rules on a whole command line as the agent typed it, whatever stands before the name (B-418): a harness that
 * matches the text (Claude Code, Copilot CLI, VS Code, Cursor, Gemini CLI) gets the line, Codex its words. The line is taken
 * whole: it is not split at `&&`, `;` or `|`, and not unwrapped from the `bash -lc` that Codex looks into; the caller does that.
 */
export function recipeLineDecision(agent: RecipeAgent, line: string): RecipeDecision {
  return RECIPES[agent]().decide(line, shellWords(line));
}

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
  const { decide: _decide, ...recipe } = RECIPES[agent as RecipeAgent]();
  return { v: 1, command: "agent recipe", ok: true, agent: agent as RecipeAgent, ...recipe };
}
