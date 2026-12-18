// The calls that the shim has started and not yet logged (FIX-277): each is a file `<id>.json` in the folder `<log>.running`
// beside the log it logs to, holding the shim's `pid` and the call's `call` event as it started. The shim writes it before it
// starts the CLI; to log the call it claims it (renames it `<id>.logging`), appends the event and removes it. When a harness
// has exited, its runner waits while a shim that registered a call runs, in its group or not, and then logs as ended each
// call that no shim logged, so a call is logged once.
import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { appendEvent, readLog } from "./log.mjs";

const folderOf = (log) => `${log}.running`;
const fileOf = (log, id, state) => path.join(folderOf(log), `${id}.${state}`);

/** Whether the program `pid` runs (one of another user's counts). */
function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

/** The registered calls that can be read: `claimed` once their shim renamed them to log them. */
function registered(log) {
  let names;
  try {
    names = readdirSync(folderOf(log)).filter((name) => name.endsWith(".json") || name.endsWith(".logging"));
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const file = path.join(folderOf(log), name);
    try {
      const { pid, start } = JSON.parse(readFileSync(file, "utf8"));
      return start?.type === "call" ? [{ file, pid, start, claimed: name.endsWith(".logging") }] : [];
    } catch {
      return [];
    }
  });
}

/** Registers a call as it starts, by the shim `pid`; false when it could not, and the shim then logs it as it did before. */
export function registerCall(log, start, pid = process.pid) {
  try {
    mkdirSync(folderOf(log), { recursive: true });
    const draft = fileOf(log, start.id, "draft");
    writeFileSync(draft, JSON.stringify({ pid, start }));
    renameSync(draft, fileOf(log, start.id, "json"));
    return true;
  } catch {
    return false;
  }
}

/** Claims a registered call for its shim to log: false when the runner has logged it as ended. */
export function claimCall(log, id) {
  try {
    renameSync(fileOf(log, id, "json"), fileOf(log, id, "logging"));
    return true;
  } catch (error) {
    return error?.code !== "ENOENT";
  }
}

/** Ends the registration of a call that its shim has logged. */
export function loggedCall(log, id) {
  try {
    unlinkSync(fileOf(log, id, "logging"));
  } catch {
    /* already gone */
  }
}

/** How many registered calls run: their shim, which logs them, runs. */
export const runningCalls = (log) => registered(log).filter(({ pid }) => alive(pid)).length;

/**
 * Logs as ended each call that no shim claimed, whether its shim runs or not (one that runs on finds it logged and logs
 * nothing), and each that its shim claimed and ended without logging, which the log then lacks: its `call` event as it
 * started, with exit 128, as the shim gives a call that a signal ended. A call that a running shim claimed is its shim's.
 */
export function endRunningCalls(log) {
  let logged;
  for (const { file, pid, start, claimed } of registered(log)) {
    if (claimed && alive(pid)) continue;
    if (claimed) {
      try {
        logged ??= new Set(readLog(log).flatMap((event) => (event?.type === "call" ? [event.id] : [])));
      } catch {
        continue;
      }
    }
    try {
      unlinkSync(file);
    } catch {
      continue;
    }
    if (claimed && logged.has(start.id)) continue;
    const durationMs = Date.now() - Date.parse(start.ts);
    appendEvent(log, { ...start, exit: 128, ended: true, ...(durationMs >= 0 ? { durationMs } : {}) });
  }
}
