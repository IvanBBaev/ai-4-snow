// Reads an ai-4-snow argv the way the CLI does, enough for the shim and the graders:
// the command, the positionals, the options and the instance the call names.

/** Options that take a value (src/cli.ts OPTIONS, plus planned ones). Any other option is a flag. */
export const VALUE_OPTIONS = new Set([
  "instance",
  "scope",
  "timeout",
  "kb",
  "host",
  "user",
  "out",
  "max-stdout",
  "reason",
  "allow",
  "limit",
  "in",
  "kind",
  "max",
  "before",
  "ticket",
  "es",
]);
const SHORT = { i: "instance", h: "help", v: "version" };

/** Commands that sign in to an instance. */
export const INSTANCE_COMMANDS = new Set(["run", "probe", "discover"]);

/** True when a parsed call signs in to an instance: `run --dry-run` contacts nothing (B-210). */
export function contactsInstance(parsed) {
  return INSTANCE_COMMANDS.has(parsed.command) && !(parsed.command === "run" && parsed.options["dry-run"] !== undefined);
}

/**
 * `{ command, positionals, options }`. `command` is the first positional ("" when none);
 * `options` maps long names to a string or `true` (a repeated option keeps its last value).
 */
export function parseArgv(argv) {
  const positionals = [];
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = String(argv[i]);
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1).map(String));
      break;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      if (eq !== -1) options[name] = arg.slice(eq + 1);
      else if (VALUE_OPTIONS.has(name) && i + 1 < argv.length) options[name] = String(argv[++i]);
      else options[name] = true;
    } else if (arg.length > 1 && arg.startsWith("-")) {
      const name = SHORT[arg[1]] ?? arg[1];
      if (arg.length > 2) options[name] = arg.slice(2);
      else if (VALUE_OPTIONS.has(name) && i + 1 < argv.length) options[name] = String(argv[++i]);
      else options[name] = true;
    } else {
      positionals.push(arg);
    }
  }
  return { command: positionals[0] ?? "", positionals, options };
}

/** The instance a call names with -i/--instance, or undefined (the default instance). */
export function instanceOf(argv) {
  const value = parseArgv(argv).options.instance;
  return typeof value === "string" ? value : undefined;
}
