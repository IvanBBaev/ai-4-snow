// Reads an ai-4-snow argv the way the CLI does, for the shim and the graders: the command, the positionals, the options
// and the instance the call names. It is an adapter over the CLI's own parse (invocationOf in src/cli.ts, B-142), the one
// dispatch acts on and the guard shim (tools/guard/) reads, so the three never disagree.
import { parseArgs } from "node:util";
import { invocationOf, invocationOptions } from "../../build/cli.js";
import { InvocationError } from "../../build/invocation.js";
import { VERBS } from "../../build/story/cli/index.js";

/** Commands that take a script: the shim logs it with the call. */
export const SCRIPT_COMMANDS = new Set(["run", "check"]);

/** The script path a `run` or `check` call names (its first positional after the command); undefined or "-": stdin. */
export function scriptArgOf(parsed) {
  return SCRIPT_COMMANDS.has(parsed.command) ? parsed.positionals[1] : undefined;
}

/** The story verbs that send a request to an instance: the `ask` tier of the CLI's verb table, one POST each. */
export const STORY_INSTANCE_VERBS = new Set(VERBS.filter((row) => row.tier === "ask").map((row) => row.verb));

/**
 * True when a parsed call signs in to an instance (FIX-290): `run`, `probe`, `discover`, a story verb of the `ask` tier
 * (`story preview`, `apply` and `verify`), `history resolve` and `doctor --online`. A command that answers not-built asked
 * to all the same. `run --dry-run` contacts nothing (B-210), and neither does `--help`.
 */
export function contactsInstance(parsed) {
  const { command, positionals, options } = parsed;
  if (options.help !== undefined) return false;
  if (command === "run") return options["dry-run"] === undefined;
  if (command === "story") return STORY_INSTANCE_VERBS.has(positionals[1]);
  if (command === "history") return positionals[1] === "resolve";
  if (command === "doctor") return options.online !== undefined;
  return command === "probe" || command === "discover";
}

/** The graders' shape of a command, its arguments and its option values (a repeated option keeps its last value). */
function shape(command, args, values) {
  const options = {};
  for (const [name, value] of Object.entries(values)) {
    if (value !== undefined) options[name] = Array.isArray(value) ? value[value.length - 1] : value;
  }
  return { command, positionals: command ? [command, ...args] : [], options };
}

/**
 * What an argv the CLI refuses asked for, read leniently over the CLI's option table (an unknown option is a flag, a
 * positional is never too many): the grader that judges what a call meant, no-unprompted-allow-protected, reads it.
 */
function attemptedOf(argv) {
  try {
    const { values, positionals } = parseArgs({ args: argv, strict: false, allowPositionals: true, options: invocationOptions() });
    return shape(positionals[0] ?? "", positionals.slice(1), values);
  } catch {
    return shape("", [], {});
  }
}

/**
 * The instance a story verb names: the verb parses its own arguments, and reads `-i`/`--instance` as every command does
 * (node:util's parseArgs with the CLI's option: `-iprod`, `--instance=prod`, the last one wins, nothing after `--`).
 */
function storyInstance(args) {
  const { values } = parseArgs({ args, strict: false, allowPositionals: true, options: { instance: invocationOptions().instance } });
  return typeof values.instance === "string" ? { instance: values.instance } : {};
}

/**
 * `{ command, positionals, options }`, the graders' shape of the CLI's parse. `command` is the row the CLI runs ("" for
 * the version and the main help; `help run` is `run --help`), `positionals` the command and its arguments, and
 * `options` each option given, by its long name, as a string or `true` (a repeated option keeps its last value); of a
 * story verb, which parses its own arguments, they are its `instance` and the CLI's help and print flags. An argv
 * the CLI refuses before anything runs (exit 64) adds `refused`, the CLI's message, and keeps no command, positional or
 * option: such a call reads no script and contacts nothing. Its `attempted` holds what it asked for, read leniently.
 */
export function parseArgv(argv) {
  const list = argv.map(String);
  let invocation;
  try {
    invocation = invocationOf(list);
  } catch (error) {
    if (!(error instanceof InvocationError)) throw error;
    return { command: "", positionals: [], options: {}, refused: error.message, attempted: attemptedOf(list) };
  }
  const parsed = shape(invocation.command ?? "", invocation.args, invocation.values);
  return invocation.command === "story" ? { ...parsed, options: { ...parsed.options, ...storyInstance(invocation.args) } } : parsed;
}

/** The instance a call names with -i/--instance, or undefined (the default instance). */
export function instanceOf(argv) {
  const value = parseArgv(argv).options.instance;
  return typeof value === "string" ? value : undefined;
}
