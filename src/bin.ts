#!/usr/bin/env node
// Executable entry: Node version guard, then the CLI. The CLI is imported only
// after the guard passes, so an old Node gets a clear message instead of a crash.

import { isatty } from "node:tty";
import { checkNodeVersion } from "./node-guard.js";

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
