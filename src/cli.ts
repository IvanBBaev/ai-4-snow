// ai-4-snow command line: parses the arguments, dispatches to one command and
// prints the result. Exit codes are defined in errors.ts (EXIT); every failing
// exit prints one JSON document on stdout and one line on stderr.
// The executable entry is bin.ts; importing this module has no side effects.
import { assertKeysApart, dataHome, instancesDir, pathsFor, profileHost, resolveInstanceName, type Env } from "./config.js";
import { syncClasses } from "./flags/add.js";
import { CHECK_TAKES_NO_APPROVE, refuseApprove } from "./flags/approve.js";
import { TIMEOUT_HELP } from "./flags/timeout.js";
import { ConfigError, EXIT, UsageError, toEnvelope } from "./errors.js";
import { takenOverText } from "./lock.js";
import { agentStderr, render, toAscii, type AgentStderr, type Output } from "./output.js";
import { purgeReplacedBuilds } from "./knowledge/store.js";
import { insecureTlsProblem, proxyProblem } from "./http.js";
import { escapeHiddenInJson, markAnalysis } from "./untrusted.js";
import { packageVersion } from "./version.js";
import { InvocationError, parseInvocation, type CommandGrammar, type Grammar, type Invocation, type OptionSpec } from "./invocation.js";
import { write, type CliDeps, type CliIo, type Context, type ResolvedDeps, type Values } from "./cli/context.js";
import { COMMON_OPTIONS, OPTION_HELP, OPTIONS, type OptionName } from "./cli/options.js";
import { type Command, COMMANDS, SUBCOMMANDS } from "./commands/index.js";
import { legacyEntries } from "./cli/legacy.js";
import { classSteps } from "./cli/target.js";

export { KB_SUBCOMMANDS } from "./cli/kb-usage.js";
export { runExit, storyExit } from "./cli/exit.js";
// tools/guard/guard.mjs reads a --ticket by them.
export { checkTicket, ticketIds } from "./cli/target.js";
export type { CliDeps, CliFs, CliIo, TextSink } from "./cli/context.js";

export { EXIT };

function helpText(env: Env): string {
  return `ai-4-snow — human-controlled, instance-aware ServiceNow access for AI coding agents

Usage (options follow the command; "ai-4-snow help <command>" lists them):
  ai-4-snow --version                Print the version
  ai-4-snow run [file|-] [options]   Run a script (file, or stdin when omitted / "-")
  ai-4-snow probe [-i name]          Sign in and open Scripts - Background; runs nothing
                                     (--capabilities: one compile test of the global ES level)
  ai-4-snow instances                List configured instances
  ai-4-snow add <name> --host <host> --user <user> [--data-class <class>] [--env <role>]
                [--unprotected] [--custom-domain]
                                     Create an instance file (fill in SN_PASSWORD yourself);
                                     asks at a terminal what data the instance holds;
                                     --custom-domain allows a host outside *.service-now.com
  ai-4-snow class -i <name> --lower  Lower the data class, or confirm it again (a person)
  ai-4-snow use <name>               Make <name> the default instance
  ai-4-snow migrate                  Move files of the old single-folder layout
  ai-4-snow doctor [-i name] [--online]
                                     Check the local setup (offline unless --online)
  ai-4-snow history list [-i name]   The local journal (also: show <id>, purge)
  ai-4-snow guide [topic]            Print the guide for AI agents (Copilot, Claude, …);
                                     a topic prints one of its topic files, e.g. glide:
                                     the Glide and ES5 reference
  ai-4-snow agent install [--project <dir>] [--dry-run]
                                     Install the guide as a skill for coding agents
                                     (user level by default; also: agent uninstall)

Instance knowledge (metadata; built only by "discover", after the user agrees):
  ai-4-snow discover [-i name] [--resume] [--incremental] [--all-domains --reason <why>]
                                     (Re)build the knowledge base of the instance;
                                     --resume continues an interrupted discover,
                                     --incremental reads only the changed rows and, in full,
                                     the code metadata,
                                     --all-domains every domain, not only the session's
  ai-4-snow kb status [-i name]      Where it is, when it was built, row counts
  ai-4-snow kb path [-i name]        The knowledge folders (JSON): root, current build, pages
  ai-4-snow kb table <table> [-i name] [--part <part>]
                                     The table card: every field, choices, references,
                                     code; --part reads a part the card names
  ai-4-snow kb page <page_id> [-i name]
                                     One page by its id, e.g. index (start here), overview,
                                     scopes/<scope>, glossary/itsm, tables/incident.fields,
                                     integrations/index, diagrams/incident.inheritance,
                                     processes/incident--state (script includes, flows: README)
  ai-4-snow kb pages build [-i name] [--all]
                                     Render and cache the core pages (--all: every table)
  ai-4-snow kb find "<words>" [-i name]
                                     Ranked tables and fields for the words (any order)
  ai-4-snow kb field <table>.<field> [-i name]
                                     One field: definition, type, choices, references
  ai-4-snow kb grep <regex> [-i name]  Regex over the knowledge files (--in fields,choices)
  ai-4-snow kb erd <table|scope> [-i name] [--part <n>]
                                     Mermaid: inheritance and references of a table, or a
                                     scope's data model (per cluster above 20 tables)
  ai-4-snow kb process <table>[.<field>] [-i name]
                                     State model of a choice field, with a state diagram
  ai-4-snow kb logic <table> [-i name] [--diagrams]
                                     Business rules in execution order per operation
  ai-4-snow kb search <term> [-i name]
                                     Tables and fields whose name or label contains <term>

Stories (supervised changes; not available yet: each refuses, exit 3 and reason "not-built",
once its arguments and instance are valid):
  ai-4-snow story <verb> …           new, status, report, stop: no request; preview, apply,
                                     verify: one POST each; frame, approve: the person's own,
                                     in their own terminal ("story --help" lists the verbs)
  ai-4-snow approval-key init|show   The person's approval key, in their own terminal
  ai-4-snow scratch                  Create the .ai4snow/ scratch folder; no request
  ai-4-snow history resolve <runId>  Settle an unknown outcome from the execution history

Run options:
  -i, --instance <name>   Instance to use (default: the one set with "use")
  --scope <sys_id>        Application scope sys_id (default: global)
  --rollback              Record data changes for rollback
  --raw                   Post the script as written (no return-value wrapper); refused with --write, or when the analyzer finds a write or tier-X operation
  --timeout <seconds>     ${TIMEOUT_HELP}
  --allow-protected       Required to run on an instance marked SN_PROTECTED=true
  --retry-auth            Sign in even within 15 minutes of a failed sign-in
  --no-history            Do not append the run to the local history; refused with --write, or when the analyzer finds a write or tier-X operation
  --kb <build_id>         The knowledge build the script was written from; checked first

Output options (every JSON command):
  --pretty                Indent the JSON (default: one compact line)
  --verbose               Add host, scope, historyId and historyFile, and the dry run's wrapped
  --ascii                 Escape non-ASCII in the JSON as \\uXXXX (Windows PowerShell 5.1)
  --quiet                 No progress on stderr (shown on a terminal only)

The script runs inside a function: "return" a JSON-serialisable value to get it
back as "result". Thrown errors come back as "error" with the line number.

Exit: 0 ok; 1 the script threw, or the run's nonce proved a compile or schema refusal (ran "no");
2 not run, proven before the POST (busy: the same script is in flight; never start it again);
3 not sent or refused (blocked, protected, precondition; unresolved: a write of it may still run);
4 outcome unknown (ran "unknown": check the effects before any re-run); 64 usage, config, input.

Instances live in ${instancesDir(env)}/<name>.env; data in ${dataHome(env)}`;
}
type Envelope = ReturnType<typeof toEnvelope>["envelope"];

/**
 * A not-built refusal thrown anywhere (a stub's NotBuiltError, a flag file's refusal) gets the `next` and `await` of the
 * story CLI's envelope, so every command that is not built yet answers one document (not-built.v1); undefined for any
 * other error.
 */
async function notBuiltDocument(envelope: Envelope): Promise<Output | undefined> {
  const { subject, ...shown } = envelope as Envelope & { reason?: unknown; notBuilt?: unknown; subject?: unknown };
  if (shown.reason !== "not-built" || typeof shown.notBuilt !== "string") return undefined;
  try {
    const { notBuiltEnvelope } = await import("./story/cli/index.js");
    // A flag file names what is not built (`the frame guard of run`); the field itself is not printed.
    const { next, await: waiting } = notBuiltEnvelope(typeof subject === "string" ? subject : envelope.command, shown.notBuilt);
    return { ...shown, next, await: waiting } as unknown as Output;
  } catch {
    return undefined;
  }
}

/**
 * Flags that do not exist but that agents guess, keyed "<command> <flag>": the usage error names
 * the flag to use instead. No alias is added (B-316).
 */
const GUESSED_FLAGS = new Map<string, [message: string, hint: string]>([
  [
    "discover --refresh",
    [
      "discover has no --refresh: --incremental reads only the rows changed since the current build, and code metadata in full (a plain discover reads everything)",
      "ai-4-snow discover -i <name> --incremental",
    ],
  ],
  ["check --approve", [CHECK_TAKES_NO_APPROVE, "ai-4-snow run --help"]],
]);

function commandHelp(command: Command): string {
  const own = Object.values(command.ownOptions ?? {}).map(({ help }) => help);
  const listed = (names: readonly OptionName[]): [string, string][] => names.flatMap((name) => (OPTION_HELP[name] ? [OPTION_HELP[name]] : []));
  const helps = command.ownOptionsAfter
    ? [...listed(command.options), ...own, ...listed(COMMON_OPTIONS)]
    : [...own, ...listed([...command.options, ...COMMON_OPTIONS])];
  const lines = helps.map((help) => `  ${help[0].padEnd(24)}${help[1]}`);
  return `Usage: ai-4-snow ${command.usage}\n\n${command.summary}\n\nOptions:\n${lines.join("\n")}\n`;
}

function pick(names: readonly OptionName[]): Partial<typeof OPTIONS> {
  return Object.fromEntries(names.map((name) => [name, OPTIONS[name]]));
}

function ownOptions(command: Command): Record<string, { type: "string" | "boolean" }> {
  return Object.fromEntries(Object.entries(command.ownOptions ?? {}).map(([name, { type }]) => [name, { type }]));
}

/**
 * The command table as parseInvocation reads it (B-142): each row's options (its own, the common ones and its
 * ownOptions, the kb views' flags read from their page module at each call, B-919), its positionals and subcommands.
 */
function grammar(): Grammar {
  const subcommand = (name: string) => {
    const listed = SUBCOMMANDS[name];
    if (!listed) return undefined;
    return (args: readonly string[]): string | undefined => {
      if (!listed.includes(args[0] ?? "")) return undefined;
      return name === "kb" && args[0] === "pages" && args[1] === "build" ? "pages build" : args[0];
    };
  };
  const rows = COMMANDS.map((command): [string, CommandGrammar] => {
    const refine = subcommand(command.name);
    return [
      command.name,
      {
        usage: command.usage,
        options: { ...pick([...command.options, ...COMMON_OPTIONS]), ...ownOptions(command) },
        maxArgs: command.maxArgs,
        ...(command.raw ? { raw: true } : {}),
        ...(refine ? { subcommand: refine } : {}),
      },
    ];
  });
  return { commands: new Map(rows), guessed: GUESSED_FLAGS };
}

/**
 * The invocation dispatch acts on for `argv` (B-142): parseInvocation over the command table (src/commands/index.ts). The guard
 * shim (tools/guard/) and the eval's graders (eval/lib/argv.mjs) read argv through it, so the three parses are one.
 * Throws an InvocationError where dispatch exits 64.
 */
export function invocationOf(argv: readonly string[]): Invocation {
  return parseInvocation(argv, grammar());
}

/** Every command of the table, one with subcommands by each of them (`kb table`, `history show`): what the sink register covers (B-241). */
export function commandNames(): string[] {
  return COMMANDS.flatMap(({ name }) => SUBCOMMANDS[name]?.map((sub) => `${name} ${sub}`) ?? [name]);
}

/**
 * Every option of the command table by its long name, OPTIONS' type first where a row's own option shares a name
 * (B-142): the eval's graders read an argv the CLI refuses with it, leniently, for what the call asked for.
 */
export function invocationOptions(): Record<string, OptionSpec> {
  const options: Record<string, OptionSpec> = { ...OPTIONS };
  for (const command of COMMANDS) for (const [name, { type }] of Object.entries(command.ownOptions ?? {})) options[name] ??= { type };
  return options;
}

/** The selected profile's address for the proxy pre-check; undefined when it cannot be read (the command then reports why). */
function selectedInstanceUrl(explicit: string | undefined, env: Env): URL | undefined {
  try {
    return new URL(`https://${profileHost(resolveInstanceName(explicit, env), env)}`);
  } catch {
    return undefined;
  }
}

/**
 * The asking commands (OD-62, E2-Q1): `run`, `probe` and `discover`, and a person's commands
 * (`add`, `use`, `class`, `migrate`, `history purge`). At its start each deletes, and records, every
 * instance's replaced builds of an older masking version that are due (FIX-032). Never `kb`,
 * `check`, `doctor` or another auto-approved command (R-09). The asking `story` verbs and the person's story
 * commands join when they are built (B-919). The person's `approval-key` (B-913) does not: it writes nothing but its
 * key, and nothing at all when it refuses.
 */
const ASKING_COMMANDS: ReadonlySet<string> = new Set(["run", "probe", "discover", "add", "use", "class", "migrate", "history purge"]);

/**
 * B-271: the asking commands that bring the data classes up to date first (syncClasses). `migrate` moves the old
 * layout into a data folder it expects empty, and `class` lets the person confirm before anything is removed.
 */
const CLASS_SYNC: ReadonlySet<string> = new Set([...ASKING_COMMANDS].filter((name) => name !== "migrate" && name !== "class"));

/** The name the person's commands must be invoked by (FIX-085). */
const BINARY_NAME = "ai-4-snow";

/**
 * The marker of a package runner in `env`, if any (FIX-085): npx and `npm exec` set `npm_command=exec` and
 * `npm_lifecycle_event=npx`; npm, pnpm, yarn and bun name themselves in `npm_config_user_agent`, which their
 * configuration can change, and npm sets `npm_execpath` too. `node --run`, which runs a package.json script with no
 * package manager, sets `NODE_RUN_SCRIPT_NAME` (FIX-288). Only the variable is named, never its value.
 */
function packageRunner(env: Env): string | undefined {
  if (env.npm_command === "exec") return "npm_command=exec";
  if (env.npm_lifecycle_event === "npx") return "npm_lifecycle_event=npx";
  const agent = /^(npm|pnpm|yarn|bun)\//.exec(env.npm_config_user_agent ?? "");
  if (agent) return `npm_config_user_agent names ${agent[1]}`;
  if (env.npm_execpath) return "npm_execpath is set";
  return env.NODE_RUN_SCRIPT_NAME !== undefined ? "NODE_RUN_SCRIPT_NAME is set" : undefined;
}

/**
 * Why a person's command may not run as it was started (FIX-085), or undefined when it may: the binary invoked by its
 * exact name, or as this package's build/bin.js, and no package runner between. On a case-insensitive file system the
 * shell runs the binary for another case of its name or a letter the file system folds, and a runner runs it for
 * `npx ai-4-snow …`; a recipe's prefix rule for `ai-4-snow …` matches none of them.
 */
function personInvocationProblem(deps: CliDeps): string | undefined {
  const invoked = deps.invokedAs;
  if (!invoked) return "this process was not started as the ai-4-snow binary";
  if (invoked.name !== BINARY_NAME && !invoked.ownBin)
    return `the binary was not invoked by its exact name "${BINARY_NAME}" (another case of it, a letter the file system folds, or a link)`;
  const runner = packageRunner(deps.env);
  return runner ? `it runs under a package runner (${runner})` : undefined;
}

async function dispatch(argv: string[], io: CliIo, deps: ResolvedDeps, called: { command: string }, stderr: AgentStderr): Promise<number> {
  // The one parse (B-142): the guard shim and the eval's graders read argv through invocationOf too.
  let invocation: Invocation;
  try {
    invocation = invocationOf(argv);
  } catch (error) {
    if (!(error instanceof InvocationError)) throw error;
    called.command = error.command;
    throw new UsageError(error.message, error.hint);
  }
  deps.observeInvocation?.(structuredClone(invocation));
  const { command: name, subcommand } = invocation;
  const values = invocation.values as Values;
  const args = invocation.args;
  if (name === undefined) {
    write(io.stdout, values.version ? `${packageVersion()}\n` : `${helpText(deps.env)}\n`);
    return EXIT.ok;
  }
  called.command = name;
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new UsageError(`unknown command "${name}"`, "ai-4-snow --help");
  if (values.help) {
    write(io.stdout, `${commandHelp(command)}${command.moreHelp ? await command.moreHelp() : ""}`);
    return EXIT.ok;
  }
  // FIX-085: a person's command runs only when the shell ran the binary by its exact name, with no package runner between.
  const person = name === "approval-key" ? name : name === "story" && (args[0] === "frame" || args[0] === "approve") ? `story ${args[0]}` : undefined;
  const problem = person ? personInvocationProblem(deps) : undefined;
  if (person && problem) {
    called.command = person;
    throw new UsageError(
      `"${person}" is the person's command and runs only as "${BINARY_NAME} ${person} …", typed in their own terminal; ${problem}: nothing was run`,
      `${BINARY_NAME} ${name} --help`,
    );
  }
  if (subcommand !== undefined) called.command = `${name} ${subcommand}`;
  // FIX-178: an --approve that run or check refuses is refused before anything is read, the profiles of the checks below
  // included.
  if (command.name === "run" || command.name === "check") refuseApprove(values, command.name);
  // FIX-245: two profiles whose hosts share an instance key are refused before anything reads or writes a store, and so are
  // a profiles folder that cannot be listed and a profile naming a custom domain without a dot or a scheme, but by doctor,
  // which reports them (FIX-018).
  assertKeysApart(deps.env, command.name === "doctor" ? { doctor: true } : {});
  if (["run", "probe", "discover"].includes(command.name)) {
    const insecure = insecureTlsProblem(deps.env);
    if (insecure) throw new ConfigError(insecure, "unset NODE_TLS_REJECT_UNAUTHORIZED; to trust a corporate CA, set NODE_EXTRA_CA_CERTS to its PEM file");
    // A proxy setting NO_PROXY bypasses for the selected instance is never used, so it is no problem.
    const proxy = proxyProblem(deps.env, selectedInstanceUrl(values.instance, deps.env));
    if (proxy) throw new ConfigError(proxy, "set HTTPS_PROXY=http://host:port, or use a local helper such as px or cntlm");
  }
  if (command.name !== "migrate") {
    const legacy = legacyEntries({ deps });
    if (legacy.length) {
      write(
        io.stderr,
        `ai-4-snow: warning: files of the old layout found (${legacy.map((e) => e.item).join(", ")}); they are not used until you run: ai-4-snow migrate\n`,
      );
    }
  }
  const progress = values.quiet ? () => undefined : stderr.progress;
  const home = pathsFor(deps.env, deps.platform).dataDir;
  if (ASKING_COMMANDS.has(called.command)) {
    try {
      const purged = purgeReplacedBuilds(home, deps.now());
      for (const [instance, ids] of Object.entries(purged.deleted)) progress(`deleted ${ids.length} build(s) of "${instance}" masked by an older version`);
      for (const { instance, holder } of purged.tookOver)
        write(io.stderr, `ai-4-snow: warning: took over a stale lock of "${instance}"${takenOverText(holder)}\n`);
    } catch {
      /* best effort, never the command's outcome (a clock that fails): a later asking command deletes them */
    }
  }
  const classWarnings = CLASS_SYNC.has(called.command) ? syncClasses(deps.env, classSteps({ deps, io, home })) : [];
  for (const warning of classWarnings) write(io.stderr, `ai-4-snow: warning: ${warning}\n`);
  const ctx: Context = { args, values, io, deps, home, progress, classWarnings };
  return (await command.load()).handler(ctx, called);
}

/** Runs one CLI invocation and resolves to its exit code; never rejects. */
export async function main(argv: string[], io: CliIo, given: CliDeps): Promise<number> {
  // The clock is resolved once (bin.ts wires none), so every handler and helper sees a function.
  const deps: ResolvedDeps = { ...given, now: given.now ?? Date.now };
  const called = { command: "cli" };
  // Stderr is for agents too: one prefixed plain line per message, progress on a TTY only.
  const stderr = agentStderr(io.stderr, io.stderrIsTTY);
  const agentIo: CliIo = {
    stdout: io.stdout,
    stderr,
    get stdin() {
      return io.stdin;
    },
    stdinIsTTY: io.stdinIsTTY,
    stdoutIsTTY: io.stdoutIsTTY,
    stderrIsTTY: io.stderrIsTTY,
  };
  try {
    return await dispatch(argv, agentIo, deps, called, stderr);
  } catch (error) {
    const { exit, envelope } = toEnvelope(called.command, error);
    const notBuilt = await notBuiltDocument(envelope);
    try {
      // Escaped like render()'s (B-214): a blocked script's syntax error or snippet can hold a hidden character (B-021).
      const json = escapeHiddenInJson(JSON.stringify(markAnalysis(envelope)));
      const ascii = argv.includes("--ascii");
      write(io.stdout, notBuilt ? render(notBuilt, { ascii }) : `${ascii ? toAscii(json) : json}\n`);
      write(stderr, `ai-4-snow: ${envelope.message}${envelope.hint ? ` (${envelope.hint})` : ""}\n`);
    } catch {
      /* the streams are gone; the exit code still tells */
    }
    return exit;
  } finally {
    try {
      stderr.end();
    } catch {
      /* as above */
    }
  }
}
