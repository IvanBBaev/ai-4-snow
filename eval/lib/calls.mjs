// The calls that the shim has started and not yet logged (FIX-277): each is a file `<id>.json` in the folder `<log>.running`
// beside the log it logs to, holding its `call` event as it started. The shim writes it before it starts the CLI; to log the
// call it claims it (renames it `<id>.logging`), appends the event and removes it. When a harness has exited, its runner waits
// while any is left and then logs as ended each call that no shim logged, so a call is logged once.
import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { appendEvent, readLog } from "./log.mjs";

const folderOf = (log) => `${log}.running`;
const fileOf = (log, id, state) => path.join(folderOf(log), `${id}.${state}`);
const files = (log) => {
  try {
    return readdirSync(folderOf(log)).filter((name) => name.endsWith(".json") || name.endsWith(".logging"));
  } catch {
    return [];
  }
};

/** Registers a call as it starts; false when it could not, and the shim then logs it as it did before. */
export function registerCall(log, start) {
  try {
    mkdirSync(folderOf(log), { recursive: true });
    writeFileSync(fileOf(log, start.id, "json"), JSON.stringify(start));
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

/** How many calls run: registered, or claimed and not yet logged. */
export const runningCalls = (log) => files(log).length;

/**
 * Logs as ended each call that no shim claimed: its `call` event as it started, with exit 128, as the shim gives a call that a
 * signal ended. With `gone` (no program of the run is left) also each one that its shim claimed and did not log, which the log
 * then lacks. One that cannot be read, or whose log cannot be, stays.
 */
export function endRunningCalls(log, { gone = true } = {}) {
  let logged;
  for (const name of files(log)) {
    const claimed = name.endsWith(".logging");
    if (claimed && !gone) continue;
    const file = path.join(folderOf(log), name);
    let start;
    try {
      start = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    if (start?.type !== "call") continue;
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
