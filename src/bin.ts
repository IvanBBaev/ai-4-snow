#!/usr/bin/env node
// Executable entry: Node version guard, then the CLI. The CLI is imported only
// after the guard passes, so an old Node gets a clear message instead of a crash.

import { isatty } from "node:tty";
import { checkNodeFlags, checkNodeVersion, checkWatchMode } from "./node-guard.js";

// The emergency envelopes below are always pure ASCII (\uXXXX escapes, lossless for JSON):
// they must survive any console code page, and output.js may not be loaded yet.
function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"));
}

// One stderr line, prefixed, without escape or control characters.
function stderrLine(message: string): string {
  return "ai-4-snow: " + message.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ") + "\n";
}

// Anything that escapes main() is a bug: report it with the internal envelope (70).
function internal(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  try {
    process.stdout.write(`${asciiJson({ v: 1, command: "cli", ok: false, failure: "internal", message: message })}\n`);
    process.stderr.write(stderrLine(`internal error: ${message}`));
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
// Node's own flags and watch mode, before the CLI, and with it any profile, is loaded: a flag
// outside the allow-list can print or write what the process reads, and watch mode, whose flags
// node hides from this process, reruns the command (FIX-017). NODE_OPTIONS stays the CLI's.
const flagged = tooOld ? undefined : checkNodeFlags(process.execArgv) || checkWatchMode(process.env);
if (tooOld) {
  process.stdout.write(`${asciiJson(tooOld)}\n`);
  process.stderr.write(stderrLine(tooOld.message));
  process.exitCode = 64;
} else if (flagged) {
  process.stdout.write(`${asciiJson(flagged)}\n`);
  process.stderr.write(stderrLine(`${flagged.message}; ${flagged.hint}`));
  process.exitCode = 64;
} else {
  // The first SIGINT/SIGTERM/SIGHUP aborts the session: a POST whose page is still out gets one
  // cancel request (3 s at most), then the session signs out (2 s at most), nothing more is sent,
  // and the normal output reports failure "interrupted" (B-033). A second signal, or 6 s, ends the
  // process.
  const interrupt = new AbortController();
  let interrupts = 0;
  const onSignal = (signal: NodeJS.Signals): void => {
    interrupts += 1;
    if (interrupts > 1) process.exit(signal === "SIGINT" ? 130 : 143);
    interrupt.abort();
    setTimeout(() => process.exit(process.exitCode !== undefined ? Number(process.exitCode) : 130), 6_000).unref();
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    try {
      process.on(signal, onSignal);
    } catch (ignored) {
      /* SIGHUP is not supported everywhere */
    }
  }
  // The own HTTPS transport (B-105) by default; AI4SNOW_TRANSPORT=fetch keeps the built-in
  // fetch, which test preloads replace with a fake instance.
  void Promise.all([import("./cli.js"), import("./http.js")]).then(([{ main }, { createTransport }]) =>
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
      {
        fetchImpl: process.env.AI4SNOW_TRANSPORT === "fetch" ? (...args) => fetch(...args) : createTransport({ env: process.env }),
        env: process.env,
        platform: process.platform,
        signal: interrupt.signal,
        execArgv: process.execArgv,
        // The terminal reader (B-913's; its stub refuses not-built until B-913 fills it), loaded on first use, never at start-up.
        readSecret: (prompt) => import("./approval/passphrase.js").then(({ readPassphrase }) => readPassphrase(prompt)),
      },
    ).then((code) => {
      process.exitCode = code;
    }),
  );
}
