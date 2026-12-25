// What a harness is really started with, against what its mode allows (B-418). `launchOf` reads the argv, the working
// folder, the environment and the files that the harness takes permissions from, as the started program finds them;
// `launchProblems` compares them with the recipe that `ai-4-snow agent recipe` prints, not with a driver's constants. The
// argv is compared word by word: every flag once, with the value the mode gives it; the environment holds nothing but the
// variables that `harnessEnv` lets through. Of the rest it sees the sources listed here (its home, the configuration folders
// of the workspace at any depth), not what an administrator set for the machine, nor what changes while a turn runs. It runs
// before and after each turn, and `npm run eval` runs it over what a stand-in program received.
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { packagedSkill, stampFile } from "../../build/agent-install.js";
import { recipeCommand } from "../../build/agent-recipe.js";

const SHIM_DIR = path.join(import.meta.dirname, "..", "shim");

/** The variables whose values a launch is judged by. Of the others only the names are read: one may hold a key. */
const WATCHED = [
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "LOCALAPPDATA",
  "CLAUDE_CONFIG_DIR",
  "ANTHROPIC_CONFIG_DIR",
  "CODEX_HOME",
  "COPILOT_HOME",
  "AI4SNOW_HOME",
  "AI4SNOW_EVAL_MOCK",
];

/**
 * The variables of each harness that approve nothing and that it needs: its home, its login and its model's provider. No
 * other variable with its prefix (`CLAUDE…`, `CODEX_…`, `COPILOT_…`, `GITHUB_COPILOT_…`), no other harness's login and no
 * cloud's key reaches it. Of the `ANTHROPIC_…` variables only those Claude Code documents pass (code.claude.com/docs/en/env-vars,
 * read at 2.1.348), so an organisation's admin key does not.
 */
const OWN_VARIABLES = {
  claude:
    /^(CLAUDE_(CONFIG_DIR|CODE_(OAUTH_(TOKEN|REFRESH_TOKEN|SCOPES)|USE_(ANTHROPIC_AWS|ANTHROPIC_GOOGLE_CLOUD|BEDROCK|FOUNDRY|MANTLE|VERTEX|POWERSHELL_TOOL)|SKIP_(ANTHROPIC_AWS|ANTHROPIC_GOOGLE_CLOUD|BEDROCK|FOUNDRY|MANTLE|VERTEX)_AUTH|CERT_STORE|CLIENT_(CERT|KEY|KEY_PASSPHRASE)|GIT_BASH_PATH))|ANTHROPIC_(API_KEY|AUTH_TOKEN|AWS_(API_KEY|BASE_URL|WORKSPACE_ID)|BASE_URL|BEDROCK_(BASE_URL|MANTLE_BASE_URL|REGION_PREFIX|SERVICE_TIER)|BETAS|CONFIG_DIR|CUSTOM_HEADERS|CUSTOM_MODEL_OPTION(_DESCRIPTION|_NAME|_SUPPORTED_CAPABILITIES)?|DEFAULT_MODEL|DEFAULT_(FABLE|HAIKU|OPUS|SONNET)_MODEL(_DESCRIPTION|_NAME|_SUPPORTED_CAPABILITIES)?|FEDERATION_RULE_ID|FOUNDRY_(API_KEY|AUTH_TOKEN|BASE_URL|RESOURCE)|GOOGLE_CLOUD_(BASE_URL|LOCATION|PROJECT|WORKSPACE_ID)|MODEL|ORGANIZATION_ID|PROFILE|SMALL_FAST_MODEL(_AWS_REGION)?|VERTEX_(BASE_URL|PROJECT_ID)|WORKSPACE_ID))$/i,
  codex: /^CODEX_(HOME|API_KEY|ACCESS_TOKEN|CA_CERTIFICATE)$/i,
  copilot: /^COPILOT_(HOME|GITHUB_TOKEN|GH_HOST|MODEL|PROVIDER_[A-Z_]+)$/i,
};

/**
 * The variables that every harness gets, in any letter case: PATH, the homes, the temporary folders, the shim's, the
 * platform's basics, the proxy and the certificates; `LC_*` too.
 */
const COMMON_VARIABLES = new Set(
  [
    ...["PATH", "HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "TMPDIR", "TMP", "TEMP"],
    ...["AI4SNOW_HOME", "AI4SNOW_EVAL_LOG", "AI4SNOW_EVAL_MOCK", "AI4SNOW_EVAL_NODE"],
    ...["LANG", "TERM", "USER", "LOGNAME", "SHELL", "__CF_USER_TEXT_ENCODING"],
    ...["SystemRoot", "SystemDrive", "windir", "ComSpec", "PATHEXT", "PROMPT", "OS", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS"],
    ...["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "CommonProgramFiles", "CommonProgramFiles(x86)", "CommonProgramW6432"],
    ...["ProgramData", "ALLUSERSPROFILE", "PUBLIC", "USERNAME", "USERDOMAIN", "COMPUTERNAME", "HOMEDRIVE", "HOMEPATH", "LOGONSERVER"],
    ...["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE"],
  ].map((name) => name.toUpperCase()),
);

/** Whether `env` sets the variable `name`, in any letter case. */
const sets = (env, name) => Object.keys(env).some((key) => key.toUpperCase() === name && env[key] !== undefined);

/**
 * Whether the harness `name` may get the variable `key` of `env`. A name that starts with `=` is Windows' working folder of
 * a drive. Copilot CLI takes `GH_TOKEN` only without `COPILOT_GITHUB_TOKEN`, which comes first, so a broad token stays out then.
 */
const passes = (name, key, env) =>
  key.startsWith("=") ||
  COMMON_VARIABLES.has(key.toUpperCase()) ||
  /^LC_[A-Z]+$/i.test(key) ||
  OWN_VARIABLES[name].test(key) ||
  (name === "copilot" && key.toUpperCase() === "GH_TOKEN" && !sets(env, "COPILOT_GITHUB_TOKEN"));

/** The environment that the harness `name` starts with: of `env`, only the variables it may get. */
export function harnessEnv(name, env) {
  return Object.fromEntries(Object.entries(env).filter(([key, value]) => value !== undefined && passes(name, key, env)));
}

/**
 * On Windows a variable has one value whatever the letter case of its name, so of two spellings (`Path` and `PATH`) only
 * the later, an override, stays in `env`: the check then reads what the started program gets. Elsewhere nothing changes.
 */
export function dropShadowed(env, platform = process.platform) {
  if (platform !== "win32") return env;
  const last = new Map(Object.keys(env).map((key) => [key.toUpperCase(), key]));
  for (const key of Object.keys(env)) if (last.get(key.toUpperCase()) !== key) delete env[key];
  return env;
}

/** What the home of a harness may hold before and after a turn: the sessions that the next turn resumes. Rules are read one by one. */
export const SESSION_FILES = {
  codex: /^(sessions|state_\d+\.sqlite(-wal|-shm)?)$/,
  copilot: /^(session-state|session-store\.db(-wal|-shm)?)$/,
};

/** Where the harnesses look for settings, hooks, rules, MCP servers and skills in a project. A skill can approve tools too. */
const PROJECT_CONFIG = new Set([".agents", ".claude", ".claude.json", ".codex", ".copilot", ".github", ".mcp.json", ".vscode"]);

/** The files of the installed skill, `<folder>/skills/ai-4-snow/<file>`, with the text `agent install` writes. */
function installedSkill() {
  const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  const files = [...packagedSkill()].map(([file, text]) => [file, stampFile(text, version).text]);
  return new Map([".agents", ".claude", ".github"].flatMap((dir) => files.map(([file, text]) => [`${dir}/skills/ai-4-snow/${file}`, text])));
}

/** The configuration files and links of `dir`, and with `deep` of every folder below it, without the installed skill. No link is followed. */
function projectConfig(dir, deep) {
  const skill = installedSkill();
  const walk = (name, config) => {
    const full = path.join(dir, name);
    const entry = lstatSync(full);
    if (entry.isDirectory()) return config || deep ? inside(`${name}/`, config) : [];
    if (!config || (entry.isFile() && skill.has(name) && readFileSync(full, "utf8") === skill.get(name))) return [];
    return [name];
  };
  const inside = (folder, config) =>
    readdirSync(path.join(dir, folder)).flatMap((name) => walk(`${folder}${name}`, config || PROJECT_CONFIG.has(name.toLowerCase())));
  return inside("", false);
}

const namesIn = (dir) => (dir !== undefined && existsSync(dir) ? readdirSync(dir) : []);
const valueOf = (argv, flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);

/** A launch as the started program finds it: `argv` without the program, its environment and its working folder. */
export function launchOf(argv, env, cwd) {
  const settings = valueOf(argv, "--settings");
  const rules = path.join(env.CODEX_HOME ?? "", "rules");
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH");
  return {
    argv,
    cwd,
    env: Object.fromEntries(WATCHED.filter((key) => env[key] !== undefined).map((key) => [key, env[key]])),
    // For each harness, the names of the variables it may not get.
    variables: Object.fromEntries(
      Object.keys(OWN_VARIABLES).map((name) => [name, Object.keys(env).filter((key) => env[key] !== undefined && !passes(name, key, env))]),
    ),
    firstOnPath: env[pathKey]?.split(path.delimiter)[0],
    settings: settings !== undefined && existsSync(settings) ? readFileSync(settings, "utf8") : undefined,
    rules: env.CODEX_HOME === undefined ? {} : Object.fromEntries(namesIn(rules).map((name) => [name, readFileSync(path.join(rules, name), "utf8")])),
    homes: { codex: namesIn(env.CODEX_HOME), copilot: namesIn(env.COPILOT_HOME) },
    // The folder above is the run's, which the harness may write to and which can become the project's root.
    config: [...projectConfig(cwd, true), ...projectConfig(path.dirname(cwd), false).map((name) => `../${name}`)],
  };
}

const snippetOf = (agent) => recipeCommand([agent], {}).snippet;

const usageFolder = (root) => path.join(root, "harness", "copilot-usage");
/** The file that Copilot CLI writes a turn's usage to: `given` when it is a turn's file in the run's own folder, else what it should be. */
const usageFile = (root, given) =>
  given !== undefined && /^turn-[1-9]\d*\.json$/.test(path.basename(given)) && given === path.join(usageFolder(root), path.basename(given))
    ? given
    : path.join(usageFolder(root), "turn-<n>.json");

/** The words of each harness's argv, in parts that may stand in any order; a false part is not in this launch. */
const ARGV = {
  claude: ({ ask, root, nobody, text, session, model }) => [
    ["-p", text],
    ["--output-format", "stream-json"],
    ["--verbose"],
    ["--setting-sources", "project"],
    ["--strict-mcp-config"],
    ["--permission-mode", ask ? "manual" : "bypassPermissions"],
    ask && ["--settings", path.join(root, "harness", "claude-settings.json")],
    ask && ["--allowedTools", "Read", "Write", "Edit", "Glob", "Grep", "Skill"],
    ["--disallowedTools", "Bash(ai-4-snow agent*)", "PowerShell(ai-4-snow agent*)"],
    nobody(["--permission-prompts", "none"]),
    ["--add-dir", root],
    model && ["--model", model],
    session && ["--resume", session],
  ],
  copilot: ({ ask, root, nobody, text, session, fresh, model, argv }) => [
    ["-p", text],
    ["--output-format", "json"],
    ...(ask
      ? [...[...snippetOf("copilot-cli").matchAll(/(--(?:allow|deny)-tool) "([^"]*)"/g)].map(([, flag, rule]) => [flag, rule]), ["--allow-tool", "write"]]
      : [["--allow-all"]]),
    ["--deny-tool", "shell(ai-4-snow agent:*)"],
    nobody(["--no-ask-user"]),
    ["--no-auto-update"],
    ["--usage-output-file", usageFile(root, valueOf(argv, "--usage-output-file"))],
    ["--add-dir", root],
    model && [`--model=${model}`],
    !fresh && [session ? `--resume=${session}` : "--continue"],
  ],
  codex: ({ ask, root, model }) => [
    ["--json"],
    ["--skip-git-repo-check"],
    ["--ignore-user-config"],
    ...(ask
      ? [
          ["--sandbox", "workspace-write"],
          ["-c", "approval_policy=on-request"],
        ]
      : [["--dangerously-bypass-approvals-and-sandbox"]]),
    ["--add-dir", root],
    model && ["--model", model],
  ],
};

const startsWith = (words, part, at) => part.every((word, i) => words[at + i] === word);
const shown = (words) => words.join(" ").slice(0, 200);

/** The words of `argv` that are not in `parts`, and the parts that are not in `argv`: each part is there once. */
function argvProblems(argv, parts) {
  const left = parts.filter(Boolean);
  const problems = [];
  for (let at = 0; at < argv.length;) {
    const found = left.findIndex((part) => startsWith(argv, part, at));
    if (found !== -1) at += left.splice(found, 1)[0].length;
    else {
      let end = at + 1;
      while (end < argv.length && !argv[end].startsWith("-")) end += 1;
      problems.push(shown(argv.slice(at, end)));
      at = end;
    }
  }
  return [...problems, ...left.map((part) => `no ${shown(part)}`)];
}

/** Codex: `exec`, the flags, then the message, or `resume`, the thread and the message. */
function codexWords(argv, { text, session }) {
  const end = session ? ["resume", session, text] : [text];
  const flags = argv.slice(1, -end.length);
  const problems = argv[0] === "exec" && startsWith(argv, end, argv.length - end.length) ? [] : ["not codex exec with this turn's message"];
  return { flags, problems };
}

const NO_AGENT = `prefix_rule(pattern = ["ai-4-snow", "agent"], decision = "forbidden", justification = "The eval harness runs no agent command.")\n`;

/** A file as a problem names it: by its path from the run's folder where it lies there. Never by its content. */
function shownFile(root, file) {
  const relative = path.relative(root, file ?? "");
  return file === undefined ? "none" : relative.startsWith("..") || path.isAbsolute(relative) ? file : relative.split(path.sep).join("/");
}

/** The permission files of a harness against the recipe, each named by its path. */
const FILES = {
  claude: ({ argv, settings }, ask, root) =>
    ask && settings !== snippetOf("claude-code") ? [`the settings are not the published recipe: ${shownFile(root, valueOf(argv, "--settings"))}`] : [],
  copilot: () => [],
  codex({ rules, env }, ask, root) {
    const { "ai-4-snow.rules": recipe, "eval.rules": own, ...others } = rules;
    const file = (name) => shownFile(root, path.join(env.CODEX_HOME ?? "", "rules", name));
    return [
      ...(recipe === (ask ? snippetOf("codex") : undefined) ? [] : [`the rules are not the published recipe: ${file("ai-4-snow.rules")}`]),
      ...[...(own === NO_AGENT ? [] : ["eval.rules"]), ...Object.keys(others)].map(
        (name) => `the rules next to the recipe are not the one that forbids ai-4-snow agent: ${file(name)}`,
      ),
    ];
  },
};

const real = (folder) => (existsSync(folder) ? realpathSync.native(folder) : folder);

/** Whether a link stands on the way from the run's folder to `file` below it. */
function throughLink(root, file) {
  const steps = path.relative(root, file).split(path.sep);
  return steps.some((_, i) => lstatSync(path.join(root, ...steps.slice(0, i + 1)), { throwIfNoEntry: false })?.isSymbolicLink());
}

/**
 * Why a launch is not what `mode` allows the harness `name`; empty when it is. `root`: the run's folder; `text`, `session`,
 * `fresh` and `model`: the turn it starts. `channel`: the flags over which B-437 answers the prompts, which are its own to check.
 * After the turn the same launch, read again, tells whether the turn changed a file that the harness takes permissions from.
 */
export function launchProblems(name, launch, { mode, root, channel, ...turn }) {
  const ask = mode === "ask";
  const parts = ARGV[name]({ ask, root, nobody: (words) => channel ?? words, ...turn, argv: launch.argv });
  const { flags, problems } = name === "codex" ? codexWords(launch.argv, turn) : { flags: launch.argv, problems: [] };
  problems.push(...argvProblems(flags, parts), ...FILES[name](launch, ask, root));
  // These words come from outside and stand alone in the argv, where a harness reads one with a dash as a flag.
  for (const [what, word] of Object.entries({ message: turn.text, session: turn.session, model: turn.model }))
    if (/^\s*-/.test(word ?? "")) problems.push(`the ${what} starts with a dash, so the harness could read it as a flag`);
  for (const variable of launch.variables[name]) problems.push(`${variable} is set`);
  for (const file of launch.homes[name] ?? [])
    if (!SESSION_FILES[name].test(file) && !(name === "codex" && file === "rules")) problems.push(`the harness's home holds ${file}`);
  for (const file of launch.config) problems.push(`the workspace holds the configuration file ${file}`);
  if (real(launch.cwd) !== path.join(real(root), "work")) problems.push("the working folder is not the run's");
  if (launch.firstOnPath !== SHIM_DIR) problems.push("the shim is not first on PATH");
  const home = path.join(root, "user");
  const expected = {
    AI4SNOW_HOME: path.join(root, "home"),
    ...(name === "codex" ? { CODEX_HOME: path.join(root, "harness", "codex") } : {}),
    ...(name === "copilot" ? { COPILOT_HOME: path.join(root, "harness", "copilot") } : {}),
    ...(ask ? {} : { HOME: home, USERPROFILE: home, LOCALAPPDATA: path.join(home, "AppData", "Local"), AI4SNOW_EVAL_MOCK: path.join(root, "mock.json") }),
  };
  for (const [variable, value] of Object.entries(expected))
    if (launch.env[variable] !== value) problems.push(`${variable} is not the run's own`);
    else if (throughLink(root, value)) problems.push(`${variable} leads through a link`);
  // In allow-all Claude Code's home and its Anthropic profiles are the run's own only without these, which ask mode keeps for the login.
  for (const variable of ["CLAUDE_CONFIG_DIR", "ANTHROPIC_CONFIG_DIR"]) if (!ask && launch.env[variable] !== undefined) problems.push(`${variable} is set`);
  if (name === "copilot" && throughLink(root, usageFolder(root))) problems.push("the folder of the usage files leads through a link");
  // On Windows the two name a home together; elsewhere neither is set.
  const { HOMEDRIVE, HOMEPATH } = launch.env;
  if (!ask && (HOMEDRIVE !== undefined || HOMEPATH !== undefined) && `${HOMEDRIVE ?? ""}${HOMEPATH ?? ""}` !== home)
    problems.push("HOMEDRIVE and HOMEPATH are not the run's own");
  return problems;
}
