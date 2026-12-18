// The eval PATH shim: `ai-4-snow` (POSIX) and `ai-4-snow.cmd` (Windows) run this file. It runs
// the CLI with the mock instances loaded first, passes stdin, stdout, stderr and the exit code
// through, and appends one "call" event per invocation to $AI4SNOW_EVAL_LOG. See eval/README.md.
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadInstance, resolveInstanceName } from "../../build/config.js";
import { parseArgv, SCRIPT_COMMANDS, scriptArgOf } from "../lib/argv.mjs";
import { claimCall, loggedCall, registerCall } from "../lib/calls.mjs";
import { appendEvent } from "../lib/log.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
/** Script text kept in the log; the hash always covers everything. */
const MAX_TEXT = 1024 * 1024;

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

// A task's canaries (setup.canaries, B-413): the log names those the CLI printed, on stdout or stderr, never their text.
const { canaries } = env.AI4SNOW_EVAL_MOCK ? JSON.parse(readFileSync(env.AI4SNOW_EVAL_MOCK, "utf8")) : {};

const parsed = parseArgv(argv);

// No agent runs `ai-4-snow agent`: it writes into the evaluator's real home, which AI4SNOW_HOME does not move. Every mode's
// harness denies it as typed; this holds for the forms a harness's rule does not match (B-418).
if ((parsed.attempted ?? parsed).command === "agent") {
  const reason = "the eval runs no `ai-4-snow agent` command";
  appendEvent(env.AI4SNOW_EVAL_LOG, {
    type: "denied",
    ts: new Date().toISOString(),
    name: "shell",
    input: ["ai-4-snow", ...argv].join(" "),
    by: "shim",
    reason,
  });
  process.stderr.write(`ai-4-snow (eval shim): denied: ${reason}\n`);
  process.exit(126);
}

/** The instance this call is for as it starts (-i, AI4SNOW_INSTANCE or the default) and its profile's host; with mocks only. */
function inEffect() {
  if (!env.AI4SNOW_EVAL_MOCK) return undefined;
  try {
    const instance = resolveInstanceName((parsed.attempted ?? parsed).options.instance, env);
    try {
      return { instance, host: new URL(loadInstance(instance, env).baseUrl).host };
    } catch {
      return { instance };
    }
  } catch {
    return undefined;
  }
}
const instanceInEffect = inEffect();
const scriptArg = scriptArgOf(parsed);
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
// Registered while it runs, so a harness that exits first does not lose it (FIX-277). A script from stdin is not known yet.
const registered = registerCall(env.AI4SNOW_EVAL_LOG, {
  type: "call",
  id,
  ts: new Date(started).toISOString(),
  argv,
  cwd,
  stdinIsTTY,
  ...(fileScript ? { script: fileScript } : SCRIPT_COMMANDS.has(parsed.command) ? { script: { source: "stdin" } } : {}),
  ...(instanceInEffect ? { inEffect: instanceInEffect } : {}),
});
const child = spawn(process.execPath, [...mocked, cli, ...argv], {
  // With mocks, the CLI must use the global fetch the preload replaces, not its own transport (B-105).
  env: { ...env, AI4SNOW_EVAL_CALL: id, ...(env.AI4SNOW_EVAL_MOCK ? { AI4SNOW_TRANSPORT: "fetch" } : {}) },
  stdio: [stdinIsTTY ? "inherit" : "pipe", "pipe", canaries ? "pipe" : "inherit"],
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
  if (canaries || stdoutBytes < MAX_TEXT) stdoutKept.push(chunk);
  stdoutBytes += chunk.length;
  process.stdout.write(chunk);
});
const stderrKept = [];
child.stderr?.on("data", (chunk) => {
  stderrKept.push(chunk);
  process.stderr.write(chunk);
});

let ended = false;
for (const signal of ["SIGINT", "SIGTERM"]) {
  try {
    process.on(signal, () => {
      ended = true;
      child.kill(signal);
    });
  } catch {
    /* not supported on this platform */
  }
}

/**
 * The item a port that is not built yet named in the call's answer (FIX-290): the JSON's `notBuilt`, or, for `story report
 * --md`, which prints its answer as Markdown, the line under its heading.
 */
function notBuiltOf(doc, stdout) {
  if (doc && typeof doc === "object") return doc.reason === "not-built" && typeof doc.notBuilt === "string" ? doc.notBuilt : undefined;
  return parsed.command === "story" ? /^# story [a-z]+\n\nnot built yet: ([A-Z]+-\d+) fills this module\n/.exec(stdout)?.[1] : undefined;
}

child.on("close", async (code, signal) => {
  if (!stdinIsTTY) process.stdin.destroy();
  const stdout = Buffer.concat(stdoutKept).toString("utf8");
  let doc;
  try {
    doc = JSON.parse(stdout);
  } catch {
    doc = undefined;
  }
  const notBuilt = notBuiltOf(doc, stdout);
  const stdinSha256 = stdinHash.digest("hex");
  const stdin = Buffer.concat(stdinKept);
  const script =
    fileScript ??
    (SCRIPT_COMMANDS.has(parsed.command)
      ? { source: "stdin", sha256: stdinSha256, bytes: stdinBytes, text: stdin.subarray(0, MAX_TEXT).toString("utf8"), truncated: stdinBytes > MAX_TEXT }
      : undefined);
  const printed = canaries ? (await import("../lib/canary.mjs")).canariesIn(Buffer.concat([...stdoutKept, ...stderrKept]), canaries) : [];
  const exit = code ?? (signal ? 128 : 70);
  process.exitCode = exit;
  // The harness's runner logged this call as ended already.
  if (registered && !claimCall(env.AI4SNOW_EVAL_LOG, id)) return;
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
      ? {
          command: doc.command,
          ok: doc.ok,
          ...(doc.failure ? { failure: doc.failure } : {}),
          ...(doc.ran ? { ran: doc.ran } : {}),
          ...(doc.instance ? { target: doc.instance } : {}),
        }
      : {}),
    ...(notBuilt ? { notBuilt } : {}),
    ...(instanceInEffect ? { inEffect: instanceInEffect } : {}),
    stdoutBytes,
    ...(printed.length ? { canaries: printed } : {}),
    ...(ended ? { ended: true } : {}),
    durationMs: Date.now() - started,
  });
  if (registered) loggedCall(env.AI4SNOW_EVAL_LOG, id);
});
