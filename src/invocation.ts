// The CLI's one parse of an argv (B-142; OD-53 I4-U21, OD-57 I4-Q26): what `dispatch` acts on, and
// what the guard shim (tools/guard/) and the eval's graders (eval/lib/argv.mjs) read, so the three
// can never disagree. They reach it through `invocationOf` in cli.ts, which hands it the command
// table; the table stays there, with each row's options and the kb views' flags their page module
// declares (B-919).
//
// A leaf: it imports nothing of the CLI, the knowledge or the analyzer, and it has no side effect.
// The rules are dispatch's, moved here unchanged: only global flags before the command; a person's
// command (`story frame`, `story approve`, `approval-key`) with nothing before it (B-919); the
// version before anything else; `help <command>` as `<command> --help`; a row that parses its own
// arguments gets them raw; every other row parses strictly (node:util's parseArgs: `--flag=value`,
// any order, `--`), with at most its own number of positionals unless `--help` asks for help.

import { parseArgs } from "node:util";

/** One option as node:util's parseArgs reads it. */
export interface OptionSpec {
  type: "string" | "boolean";
  short?: string;
  multiple?: boolean;
}

/** How one row of the command table reads its arguments. */
export interface CommandGrammar {
  /** The usage line after "ai-4-snow ", for the "unexpected argument" error. */
  usage: string;
  /** Every option the command takes, the common ones included; any other is a usage error. */
  options: Readonly<Record<string, OptionSpec>>;
  /** Most positional arguments the command takes. */
  maxArgs: number;
  /** The row parses its own arguments (B-919: `story`, `approval-key`): no strict parse. */
  raw?: boolean;
  /** The subcommand its arguments name (`kb status`, `kb pages build`), which refines the command an envelope names. */
  subcommand?: (args: readonly string[]) => string | undefined;
}

/** The command table as the parse reads it. */
export interface Grammar {
  commands: ReadonlyMap<string, CommandGrammar>;
  /** Flags that do not exist but that agents guess, keyed "<command> <flag>": the usage error names the one to use. */
  guessed?: ReadonlyMap<string, readonly [message: string, hint: string]>;
}

/** Parsed option values by long name: a string, `true`, or the strings of a repeatable option. */
export type InvocationValues = Record<string, string | boolean | string[] | undefined>;

/**
 * What dispatch acts on. `command` is the row it runs; undefined means no row runs: `values.version`
 * prints the version, anything else the main help. `subcommand` refines the command an envelope
 * names (`${command} ${subcommand}`); it is never set when `values.help` asks for the row's help.
 */
export interface Invocation {
  command: string | undefined;
  subcommand: string | undefined;
  values: InvocationValues;
  args: string[];
}

/** An argv the CLI refuses as a usage error (exit 64), before anything runs; `command` is the one its envelope names. */
export class InvocationError extends Error {
  constructor(
    message: string,
    readonly hint: string,
    readonly command: string,
  ) {
    super(message);
    this.name = "InvocationError";
  }
}

/** The only arguments allowed before the command name. */
export const GLOBAL_FLAGS: ReadonlySet<string> = new Set(["-h", "--help", "-v", "--version", "--pretty", "--verbose", "--ascii", "--quiet"]);

/** The global flags by the value each sets. */
const GLOBAL_VALUES = new Map<string, string>([
  ["-h", "help"],
  ["--help", "help"],
  ["-v", "version"],
  ["--version", "version"],
  ["--pretty", "pretty"],
  ["--verbose", "verbose"],
  ["--ascii", "ascii"],
  ["--quiet", "quiet"],
]);

/** The print flags a row that parses its own arguments leaves to the CLI (B-919). */
const PRINT_FLAGS = new Map<string, "pretty" | "verbose" | "ascii" | "quiet">([
  ["--pretty", "pretty"],
  ["--verbose", "verbose"],
  ["--ascii", "ascii"],
  ["--quiet", "quiet"],
]);

/**
 * The arguments of a row that parses its own (B-919): the global flags before the command, `-h`/`--help` anywhere and
 * the print flags after the first argument become values; the rest stays as given. A print flag first (`story --pretty
 * approve`) stays an argument, so it still meets the verb's own check.
 */
function rawArguments(before: readonly string[], rest: readonly string[]): { values: InvocationValues; args: string[] } {
  const values: InvocationValues = {};
  for (const flag of before) {
    const printFlag = PRINT_FLAGS.get(flag);
    if (printFlag) values[printFlag] = true;
    else if (flag === "-h" || flag === "--help") values.help = true;
  }
  const end = rest.indexOf("--");
  const args: string[] = [];
  rest.forEach((arg, index) => {
    const option = end === -1 || index < end;
    const printFlag = option && index > 0 ? PRINT_FLAGS.get(arg) : undefined;
    if (option && (arg === "-h" || arg === "--help")) values.help = true;
    else if (printFlag) values[printFlag] = true;
    else args.push(arg);
  });
  return { values, args };
}

/**
 * The person's commands (OD-52 I4-Q7): `approval-key`, and `story` whose first argument is `frame` or `approve`. They
 * accept only their canonical prefix form, so no order of the arguments slips past a recipe's prefix deny (B-919).
 */
function personCommand(argv: readonly string[], at: number): string | undefined {
  const name = argv[at];
  const verb = argv[at + 1];
  if (name === "approval-key") return name;
  return name === "story" && (verb === "frame" || verb === "approve") ? `story ${verb}` : undefined;
}

/** Strict parsing of a row's own options and positionals. */
function strictArguments(name: string, command: CommandGrammar, argv: readonly string[], grammar: Grammar): { values: InvocationValues; args: string[] } {
  const end = argv.indexOf("--");
  for (const arg of end === -1 ? argv : argv.slice(0, end)) {
    const guessed = grammar.guessed?.get(`${name} ${arg.split("=")[0]}`);
    if (guessed) throw new InvocationError(guessed[0], guessed[1], name);
  }
  try {
    const { values, positionals } = parseArgs({ args: [...argv], allowPositionals: true, strict: true, options: { ...command.options } });
    if (!values.help && (name === "check" || name === "run") && typeof values.scope === "string" && !values.scope.trim()) {
      throw new InvocationError("--scope requires a non-empty value", "omit --scope for global", name);
    }
    if (!values.help && positionals.length > command.maxArgs) {
      throw new InvocationError(`unexpected argument "${positionals[command.maxArgs]}"; usage: ai-4-snow ${command.usage}`, `ai-4-snow ${name} --help`, name);
    }
    return { values: values as InvocationValues, args: positionals };
  } catch (error) {
    if ((error as { code?: string }).code?.startsWith("ERR_PARSE_ARGS")) {
      throw new InvocationError((error as Error).message.split("\n")[0] ?? "invalid arguments", `ai-4-snow ${name} --help`, name);
    }
    throw error;
  }
}

/**
 * The invocation `argv` makes, read with `grammar` exactly as dispatch reads it. Throws an
 * {@link InvocationError} for an argv dispatch refuses with exit 64; any other error is a bug.
 */
export function parseInvocation(argv: readonly string[], grammar: Grammar): Invocation {
  // Only global flags may come before the command name; command options follow it.
  const at = argv.findIndex((arg) => !arg.startsWith("-") || arg === "-");
  const before = at === -1 ? argv : argv.slice(0, at);
  const unknown = before.find((arg) => !GLOBAL_FLAGS.has(arg));
  if (unknown) throw new InvocationError(`unknown option "${unknown}" before the command`, "ai-4-snow --help", "cli");
  const person = personCommand(argv, at);
  if (person && before.length) {
    throw new InvocationError(
      `"${person}" is the person's command and takes nothing before it: the person runs exactly "ai-4-snow ${person} …" in their own terminal`,
      `ai-4-snow ${person.split(" ")[0]} --help`,
      person,
    );
  }
  const flags: InvocationValues = {};
  for (const flag of before) flags[GLOBAL_VALUES.get(flag) ?? flag] = true;
  if (flags.version) return { command: undefined, subcommand: undefined, values: flags, args: [] };
  const name = at === -1 ? undefined : argv[at];
  if (!name || name === "help") {
    // `help <command>` is `<command> --help`, the same path and bytes (B-919; B-422 gives it its texts); later words are ignored.
    const asked = name && argv.slice(at + 1).find((arg) => !arg.startsWith("-"));
    if (asked) return parseInvocation([...before, asked, "--help"], grammar);
    return { command: undefined, subcommand: undefined, values: flags, args: [] };
  }
  const command = grammar.commands.get(name);
  if (!command) throw new InvocationError(`unknown command "${name}"`, "ai-4-snow --help", name);
  const rest = argv.slice(at + 1);
  const { values, args } = command.raw ? rawArguments(before, rest) : strictArguments(name, command, [...before, ...rest], grammar);
  return { command: name, subcommand: values.help ? undefined : command.subcommand?.(args), values, args };
}
