// The Node version floor, node's own flags and watch mode, checked by bin.ts before anything else
// is loaded.
// Keep this file free of syntax newer than ES2018 (no ?. or ??): it has to parse
// on the old Node versions it reports on.

export const MIN_NODE = "22.13.0";

export interface VersionFailure {
  v: 1;
  command: "bin";
  ok: false;
  failure: "usage";
  message: string;
}

export interface FlagFailure extends VersionFailure {
  hint: string;
}

/**
 * The only flags ai-4-snow starts with on node's own command line (`process.execArgv`; FIX-017).
 * Any other node flag can print or write what the process reads, a profile's password with it
 * (V8's `--trace` prints every call's arguments), or load code, and npm's shim starts node
 * without any. Each entry prints no value and writes nothing: source maps, the heap size (an
 * out-of-memory abort, likelier with a small heap, can leave a core dump where those are on, as
 * any Node's can), the warning switches (their stack traces show functions and lines), the DNS
 * order for a network whose IPv6 is broken, and the CA choices, which a protected instance
 * refuses (B-227). Not V8's `--stack-size`: V8 trusts it, and set too high, a deep recursion
 * crashes the process with SIGSEGV, leaving a core dump where those are on.
 */
export const NODE_FLAGS = [
  "--enable-source-maps",
  "--max-old-space-size",
  "--no-warnings",
  "--no-deprecation",
  "--trace-warnings",
  "--trace-deprecation",
  "--dns-result-order",
  "--use-system-ca",
  "--use-openssl-ca",
  "--use-bundled-ca",
];

/**
 * Returns the exit-64 envelope when node was started with a flag outside NODE_FLAGS, else
 * undefined. A token that is no flag is the value of the one before it; a flag is named by its
 * name before any `=` (`_` read as `-`), never with its value, and one with a single dash is
 * never on the list.
 */
export function checkNodeFlags(execArgv: readonly string[]): FlagFailure | undefined {
  const refused: string[] = [];
  for (const arg of execArgv) {
    if (arg.charAt(0) !== "-") continue;
    const name = (arg.split("=")[0] as string).replace(/_/g, "-");
    if (arg.indexOf("--") === 0 && NODE_FLAGS.indexOf(name) !== -1) continue;
    // Node refuses a short flag with its value attached (`-r./x`) before this runs; still, only its first two characters are shown.
    const shown = /^--?[A-Za-z0-9-]+$/.test(name) ? name : arg.slice(0, 2);
    if (refused.indexOf(shown) === -1) refused.push(shown);
  }
  if (!refused.length) return undefined;
  return {
    v: 1,
    command: "bin",
    ok: false,
    failure: "usage",
    message: `node was started with ${refused.join(", ")}, which ai-4-snow refuses before it reads anything: a node flag can print or write what the process reads, a profile's password with it, or load code into it`,
    hint: `run ai-4-snow without node flags, as npm's shim does; on node's own command line it takes only ${NODE_FLAGS.join(", ")}`,
  };
}

/**
 * Returns the exit-64 envelope when node runs ai-4-snow in watch mode, else undefined. Watch mode
 * (`--watch`, `--watch-path`) reruns the command whenever a watched file changes: a confirmed run
 * on a protected instance repeats without a new confirmation, a `run --write` with whatever the
 * file then holds. Node removes those flags from the process it reruns (Node 26 from its
 * NODE_OPTIONS too) and sets WATCH_REPORT_DEPENDENCIES there, which alone shows it (FIX-017).
 */
export function checkWatchMode(env: { readonly [name: string]: string | undefined }): FlagFailure | undefined {
  if (env.WATCH_REPORT_DEPENDENCIES === undefined) return undefined;
  return {
    v: 1,
    command: "bin",
    ok: false,
    failure: "usage",
    message:
      "node runs ai-4-snow in watch mode (WATCH_REPORT_DEPENDENCIES is set), which ai-4-snow refuses before it reads anything: watch mode reruns the command whenever a watched file changes, a confirmed run on a protected instance without a new confirmation, a run --write with whatever the file then holds",
    hint: "run ai-4-snow without node's --watch or --watch-path, on node's command line or in NODE_OPTIONS; if a watched process passed WATCH_REPORT_DEPENDENCIES on to this one, unset it for ai-4-snow",
  };
}

function parts(version: string): number[] {
  return version
    .replace(/^v/, "")
    .split(/[.-]/)
    .slice(0, 3)
    .map((n) => Number.parseInt(n, 10) || 0);
}

/** Returns the exit-64 envelope when `version` is below MIN_NODE, else undefined. */
export function checkNodeVersion(version: string): VersionFailure | undefined {
  const have = parts(version);
  const need = parts(MIN_NODE);
  for (let i = 0; i < need.length; i++) {
    const a = have[i] || 0;
    const b = need[i] || 0;
    if (a > b) return undefined;
    if (a < b) {
      return {
        v: 1,
        command: "bin",
        ok: false,
        failure: "usage",
        message: `ai-4-snow needs Node ${MIN_NODE} or newer; this is Node ${version}. Install a current Node LTS and retry.`,
      };
    }
  }
  return undefined;
}
