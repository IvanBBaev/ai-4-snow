// doctor's node-options check: Node's flags, from NODE_OPTIONS and node's own command line.

import type { Env } from "../config.js";
import { commandFlagNames, nodeOptionNames, RISKY_NODE_FLAG } from "../http.js";
import { ok, warn, fail, type DoctorCheck } from "./check.js";

/** Where `--tls-keylog` makes Node write the keys of every TLS connection to a file: NODE_OPTIONS, else node's own command line. */
export function keylogSource(env: Env, execArgv: readonly string[]): string | undefined {
  if (nodeOptionNames(env.NODE_OPTIONS).includes("--tls-keylog")) return "NODE_OPTIONS has --tls-keylog";
  if (commandFlagNames(execArgv).includes("--tls-keylog")) return "node started with --tls-keylog";
  return undefined;
}

const NODE_OPTIONS_HINT = "make sure you set NODE_OPTIONS yourself (a repository's editor or terminal settings can set it); unset what you do not need";
const COMMAND_HINT = "run ai-4-snow itself, not node with those flags";

/**
 * Node's flags, by name only (never their values), in NODE_OPTIONS and on node's own command
 * line (`execArgv`, FIX-017): a warning for the risky ones, the list a protected instance
 * refuses (http.ts, SEC-R-10), and a failure for `--tls-keylog` (FIX-017), which hands whoever
 * reads its file the sign-in and every result.
 */
export function nodeOptionsCheck(env: Env, execArgv: readonly string[] = []): DoctorCheck {
  const fromEnv = nodeOptionNames(env.NODE_OPTIONS);
  const fromCommand = commandFlagNames(execArgv);
  const riskyOf = (flags: string[]): string[] => [...new Set(flags.filter((flag) => RISKY_NODE_FLAG.test(flag)))];
  const envRisky = riskyOf(fromEnv);
  const commandRisky = riskyOf(fromCommand);
  const keylog = keylogSource(env, execArgv);
  if (keylog) {
    const inEnv = keylog.startsWith("NODE_OPTIONS");
    return fail(
      "node-options",
      `${keylog}: ${inEnv ? "every Node process" : "this process"} writes the keys of its TLS connections to a file, and whoever reads it can decrypt the sign-in (the password) and every result. A protected instance refuses these flags: ${[
        ...new Set([...envRisky, ...commandRisky]),
      ].join(", ")}`,
      [
        ...(inEnv
          ? [
              "remove --tls-keylog from NODE_OPTIONS and find out who set it (a repository's editor or terminal settings can set it); unset what you do not need",
            ]
          : []),
        ...(commandRisky.length ? [COMMAND_HINT] : []),
      ].join("; "),
    );
  }
  if (envRisky.length || commandRisky.length) {
    return warn(
      "node-options",
      [
        ...(envRisky.length
          ? [
              `NODE_OPTIONS loads code into every Node process, opens it to a debugger, writes its memory or environment to disk, or changes its TLS, CA store, OpenSSL setup or proxy, and a protected instance refuses it: ${envRisky.join(", ")}`,
            ]
          : []),
        ...(commandRisky.length
          ? [
              `node started with flags that load code into this process, open it to a debugger, write its memory or environment to disk, or change its TLS, CA store, OpenSSL setup or proxy, and a protected instance refuses them: ${commandRisky.join(", ")}`,
            ]
          : []),
      ].join("; "),
      [...(envRisky.length ? [NODE_OPTIONS_HINT] : []), ...(commandRisky.length ? [COMMAND_HINT] : [])].join("; "),
    );
  }
  const shown = fromEnv.length
    ? `NODE_OPTIONS flags: ${fromEnv.join(", ")}`
    : env.NODE_OPTIONS?.trim()
      ? "NODE_OPTIONS holds no flags"
      : "NODE_OPTIONS is not set";
  return ok("node-options", `${shown}${fromCommand.length ? `; node started with ${fromCommand.join(", ")}` : ""}`);
}
