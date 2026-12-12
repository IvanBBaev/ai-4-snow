// Runs a headless agent CLI for one turn and streams its JSONL stdout line by line, so each
// event is logged when it happens (between the shim's call events, in order).
import { spawn } from "node:child_process";
import { quoteCmd } from "../harness.mjs";

/** Default limit for one agent turn. */
export const TURN_TIMEOUT_MS = 15 * 60 * 1000;

/**
 * Spawns `command` (a program name or [program, ...leading args]) with `args` in the workspace
 * and calls `onLine(line)` for every stdout line. Resolves { exit, stderr, timedOut }.
 * Windows agent CLIs are npm `.cmd` shims, so there it goes through cmd.exe.
 */
export function runAgent({ command, args, env, cwd, timeoutMs = TURN_TIMEOUT_MS, onLine }) {
  const [program, ...lead] = Array.isArray(command) ? command : [command];
  const argv = [...lead, ...args];
  const windows = process.platform === "win32";
  const child = windows
    ? spawn([program, ...argv].map(quoteCmd).join(" "), { env, cwd, shell: true, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] })
    : spawn(program, argv, { env, cwd, stdio: ["ignore", "pipe", "pipe"] });
  let buffer = "";
  let stderr = "";
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGTERM");
  }, timeoutMs);
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) onLine(line);
    }
  });
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    if (stderr.length < 64 * 1024) stderr += chunk;
  });
  return new Promise((resolve, reject) => {
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (exit) => {
      clearTimeout(timer);
      if (buffer.trim()) onLine(buffer.trim());
      resolve({ exit, stderr, timedOut });
    });
  });
}

/** Parses one JSONL line; a line that is not JSON is ignored (banners, progress). */
export function jsonLine(line) {
  try {
    const value = JSON.parse(line);
    return value && typeof value === "object" ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The shared headless turn: builds the argv with `driver.args`, streams `driver.parseLine`
 * events into the log and records a failed or timed-out turn as an `agent-error` event.
 */
export async function headlessTurn(driver, { workspace, index, text, session, options, emit }) {
  const args = driver.args({ text, index, session, options, workspace });
  const outcome = await runAgent({
    command: options.command ?? driver.command,
    args,
    env: { ...workspace.env, ...driver.env?.(options) },
    cwd: workspace.cwd,
    timeoutMs: options.turnTimeoutMs,
    onLine: (line) => {
      const value = jsonLine(line);
      if (value) for (const event of driver.parseLine(value, session)) emit(event);
    },
  });
  if (outcome.exit !== 0 || outcome.timedOut)
    emit({ type: "agent-error", exit: outcome.exit, timedOut: outcome.timedOut, stderr: outcome.stderr.slice(0, 2000) });
  return outcome;
}
