#!/usr/bin/env node
// Executable entry: Node version guard, then the CLI. The CLI is imported only
// after the guard passes, so an old Node gets a clear message instead of a crash.

import { isatty } from "node:tty";
import { checkNodeVersion } from "./node-guard.js";

// Anything that escapes main() is a bug: report it with the internal envelope (70).
function internal(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  try {
    process.stdout.write(`${JSON.stringify({ v: 1, command: "cli", ok: false, failure: "internal", message: message })}\n`);
    process.stderr.write(`ai-4-snow: internal error: ${message}\n`);
  } catch (ignored) {
    /* the streams are gone; the exit code still tells */
  }
  process.exit(70);
}
process.on("uncaughtException", internal);
process.on("unhandledRejection", internal);
// A reader that closes the pipe early (e.g. `ai-4-snow guide | head`) is not an error.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EPIPE") internal(error);
});

const tooOld = checkNodeVersion(process.versions.node);
if (tooOld) {
  process.stdout.write(`${JSON.stringify(tooOld)}\n`);
  process.stderr.write(`${tooOld.message}\n`);
  process.exitCode = 64;
} else {
  import("./cli.js").then(({ main }) =>
    main(
      process.argv.slice(2),
      {
        stdout: process.stdout,
        stderr: process.stderr,
        get stdin() {
          return process.stdin;
        },
        stdinIsTTY: isatty(0),
        stdoutIsTTY: isatty(1),
        stderrIsTTY: isatty(2),
      },
      { fetchImpl: (...args) => fetch(...args), now: Date.now, env: process.env, platform: process.platform },
    ).then((code) => {
      process.exitCode = code;
    }),
  );
}
