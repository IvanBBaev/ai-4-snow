#!/usr/bin/env node
// Executable entry: Node version guard, then the CLI. The CLI is imported only
// after the guard passes, so an old Node gets a clear message instead of a crash.

import { realpathSync } from "node:fs";
import path from "node:path";
import { isatty } from "node:tty";
import { fileURLToPath } from "node:url";
import { checkNodeFlags, checkNodeVersion, checkWatchMode } from "./node-guard.js";

// The emergency envelopes below are always pure ASCII (\uXXXX escapes, lossless for JSON):
// they must survive any console code page, and output.js may not be loaded yet.
function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"));
}

// A copy of untrusted.ts's hidden characters (FIX-072), as that module needs a newer Node than this one to parse;
// test/analyzer/hidden.test.js fails when the two differ.
const HIDDEN =
  /[\p{Cf}\p{Default_Ignorable_Code_Point}\u00ad\u034f\u0600-\u0605\u061c\u06dd\u070f\u0890\u0891\u08e2\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{110bd}\u{110cd}\u{13430}-\u{1343f}\u{e0000}-\u{e0fff}]/gu;

// One stderr line, prefixed, without escape or control characters, hidden ones visible as \uXXXX.
function stderrLine(message: string): string {
  const visible = message.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(HIDDEN, (char) => {
    const code = (char.codePointAt(0) as number).toString(16);
    return code.length > 4 ? "\\u{" + code + "}" : "\\u" + code.padStart(4, "0");
  });
  return "ai-4-snow: " + visible + "\n";
}

// How the shell started this process (FIX-085): the name of the file it ran, and whether that file is this build/bin.js,
// which the Windows .cmd and .ps1 shims and `node build/bin.js` run. Links are resolved in the folder only: resolved in
// the name too, another case of it or a letter the file system folds would lead through the link to this file.
function invokedAs(script: string | undefined): { name: string; ownBin: boolean } {
  if (!script) return { name: "", ownBin: false };
  const name = path.basename(script);
  let folder = path.dirname(path.resolve(script));
  try {
    folder = realpathSync(folder);
  } catch (ignored) {
    /* compared as given */
  }
  const given = path.join(folder, name);
  const own = fileURLToPath(import.meta.url);
  return { name: name, ownBin: process.platform === "win32" ? given.toLowerCase() === own.toLowerCase() : given === own };
}

// How long an internal error waits for its reader to take both lines (FIX-217).
const DRAIN_MS = 5_000;
let failing = false;

// What a stream still holds that its reader has not taken; a destroyed one holds nothing it can hand over.
function held(stream: NodeJS.WriteStream): number {
  return stream.destroyed ? 0 : stream.writableLength;
}

// From now on the stream takes nothing more, so the envelope stays the one JSON document on stdout.
function mute(stream: NodeJS.WriteStream): void {
  stream.write = ((...args: unknown[]): boolean => {
    const done = args.find((arg) => typeof arg === "function") as (() => void) | undefined;
    if (done) process.nextTick(done);
    return true;
  }) as typeof stream.write;
}

// Anything that escapes main() is a bug: report it with the internal envelope (70). Node writes to a pipe or a socket
// without blocking (it blocks only on a Windows pipe), so what the reader's buffer did not take is still queued when a
// write returns, and an exit at once would cut the line there. The process exits once both lines are taken, or after
// DRAIN_MS when the reader stops reading (FIX-217). Another error while it waits is not reported: the first one is.
function internal(error: unknown): void {
  if (failing) return;
  failing = true;
  process.exitCode = 70;
  const message = error instanceof Error ? error.message : String(error);
  const leave = (): void => {
    if (held(process.stdout) === 0 && held(process.stderr) === 0) process.exit(70);
  };
  setTimeout(() => process.exit(70), DRAIN_MS);
  const lines: [NodeJS.WriteStream, string][] = [
    [process.stdout, `${asciiJson({ v: 1, command: "cli", ok: false, failure: "internal", message: message })}\n`],
    [process.stderr, stderrLine(`internal error: ${message}`)],
  ];
  for (const [stream, line] of lines) {
    try {
      stream.write(line, leave);
    } catch (ignored) {
      /* the stream is gone; the exit code still tells */
    }
  }
  mute(process.stdout);
  mute(process.stderr);
  leave();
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
        // The terminal reader (B-913): /dev/tty with echo off, loaded on first use, never at start-up.
        readSecret: (prompt, options) => import("./approval/passphrase.js").then(({ readPassphrase }) => readPassphrase(prompt, options)),
        // The name the person's commands must have been invoked by (FIX-085), from the file the shell ran alone.
        invokedAs: invokedAs(process.argv[1]),
      },
    ).then((code) => {
      // After an internal error the exit stays 70, also when a signal's timer ends the wait (FIX-217).
      if (!failing) process.exitCode = code;
    }),
  );
}
