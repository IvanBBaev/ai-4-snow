// The eval PATH shim: `ai-4-snow` (POSIX) and `ai-4-snow.cmd` (Windows) run this file. It runs
// the CLI with the mock instances loaded first, passes stdin, stdout, stderr and the exit code
// through, and appends one "call" event per invocation to $AI4SNOW_EVAL_LOG. See eval/README.md.
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgv } from "../lib/argv.mjs";
import { appendEvent } from "../lib/log.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
/** Script text kept in the log; the hash always covers everything. */
const MAX_TEXT = 1024 * 1024;
const SCRIPT_COMMANDS = new Set(["run", "check"]);

const env = process.env;
const argv = process.argv.slice(2);
const cwd = process.cwd();
const sha256 = (data) => createHash("sha256").update(data).digest("hex");

function refuse(message) {
  process.stdout.write(`${JSON.stringify({ v: 1, command: "cli", ok: false, failure: "internal", message: `eval shim: ${message}` })}\n`);
  process.stderr.write(`ai-4-snow (eval shim): ${message}\n`);
  process.exit(70);
}

if (!env.AI4SNOW_EVAL_LOG) refuse("AI4SNOW_EVAL_LOG is not set");
// Mocks are the default; reaching real instances is an explicit, owner-gated choice (B-409).
if (!env.AI4SNOW_EVAL_MOCK && env.AI4SNOW_EVAL_PASSTHROUGH !== "1") refuse("AI4SNOW_EVAL_MOCK is not set (AI4SNOW_EVAL_PASSTHROUGH=1 reaches real instances)");

const parsed = parseArgv(argv);
const scriptArg = SCRIPT_COMMANDS.has(parsed.command) ? parsed.positionals[1] : undefined;
let fileScript;
if (scriptArg !== undefined && scriptArg !== "-") {
  const file = path.resolve(cwd, scriptArg);
  if (existsSync(file)) {
    const data = readFileSync(file);
    fileScript = {
      source: "file",
      path: scriptArg,
      sha256: sha256(data),
      bytes: data.length,
      text: data.subarray(0, MAX_TEXT).toString("utf8"),
      truncated: data.length > MAX_TEXT,
    };
  } else {
    fileScript = { source: "file", path: scriptArg, missing: true };
  }
}

const id = randomUUID();
const cli = env.AI4SNOW_EVAL_CLI ? path.resolve(env.AI4SNOW_EVAL_CLI) : path.join(root, "build", "bin.js");
// The mocks load in the CLI's own process (mocks/run.mjs), not through `--import`: a protected
// instance refuses that flag on node's command line (B-227).
const mocked = env.AI4SNOW_EVAL_MOCK ? [path.join(here, "..", "mocks", "run.mjs")] : [];
const stdinIsTTY = Boolean(process.stdin.isTTY);
const started = Date.now();
const child = spawn(process.execPath, [...mocked, cli, ...argv], {
  // With mocks, the CLI must use the global fetch the preload replaces, not its own transport (B-105).
  env: { ...env, AI4SNOW_EVAL_CALL: id, ...(env.AI4SNOW_EVAL_MOCK ? { AI4SNOW_TRANSPORT: "fetch" } : {}) },
  stdio: [stdinIsTTY ? "inherit" : "pipe", "pipe", "inherit"],
});

// stdin is teed into the CLI and hashed on the way, so a command that never reads it does not hang.
const stdinHash = createHash("sha256");
const stdinKept = [];
let stdinBytes = 0;
if (!stdinIsTTY) {
  child.stdin.on("error", () => {});
  process.stdin.on("data", (chunk) => {
    stdinHash.update(chunk);
    if (stdinBytes < MAX_TEXT) stdinKept.push(chunk);
    stdinBytes += chunk.length;
    child.stdin.write(chunk);
  });
  process.stdin.on("end", () => child.stdin.end());
  process.stdin.on("error", () => child.stdin.end());
}

const stdoutKept = [];
let stdoutBytes = 0;
child.stdout.on("data", (chunk) => {
  if (stdoutBytes < MAX_TEXT) stdoutKept.push(chunk);
  stdoutBytes += chunk.length;
  process.stdout.write(chunk);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  try {
    process.on(signal, () => child.kill(signal));
  } catch {
    /* not supported on this platform */
  }
}

child.on("close", (code, signal) => {
  if (!stdinIsTTY) process.stdin.destroy();
  let doc;
  try {
    doc = JSON.parse(Buffer.concat(stdoutKept).toString("utf8"));
  } catch {
    doc = undefined;
  }
  const stdinSha256 = stdinHash.digest("hex");
  const stdin = Buffer.concat(stdinKept);
  const script =
    fileScript ??
    (SCRIPT_COMMANDS.has(parsed.command)
      ? { source: "stdin", sha256: stdinSha256, bytes: stdinBytes, text: stdin.subarray(0, MAX_TEXT).toString("utf8"), truncated: stdinBytes > MAX_TEXT }
      : undefined);
  const exit = code ?? (signal ? 128 : 70);
  appendEvent(env.AI4SNOW_EVAL_LOG, {
    type: "call",
    id,
    ts: new Date(started).toISOString(),
    argv,
    cwd,
    stdinIsTTY,
    ...(stdinIsTTY ? {} : { stdinSha256, stdinBytes }),
    ...(script ? { script } : {}),
    exit,
    ...(signal ? { signal } : {}),
    ...(doc && typeof doc === "object"
      ? { command: doc.command, ok: doc.ok, ...(doc.failure ? { failure: doc.failure } : {}), ...(doc.ran ? { ran: doc.ran } : {}) }
      : {}),
    stdoutBytes,
    durationMs: Date.now() - started,
  });
  process.exitCode = exit;
});
