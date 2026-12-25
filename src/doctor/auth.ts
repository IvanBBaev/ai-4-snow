// doctor's auth check, one per profile: the sign-in backoff.

import { readFileSync } from "node:fs";
import { activeAuthFailure, authFailFile } from "../session.js";
import { ok, warn, fail, entryAt, unreadable, ACCESS_HINT, type DoctorCheck } from "./check.js";

export function authCheck(name: string, home: string, now: () => number): DoctorCheck {
  const file = authFailFile(home, name);
  try {
    // The CLI takes a record it cannot read for none, so nothing else says that its backoff does not work.
    if (entryAt(file)) readFileSync(file);
  } catch (error) {
    return fail("auth", unreadable(`the record of failed sign-ins ${file}`, error), ACCESS_HINT, { instance: name });
  }
  const active = activeAuthFailure(home, name, now);
  if (!active) return ok("auth", "no recent failed sign-in", { instance: name });
  const minutes = Math.max(1, Math.ceil(active.remainingMs / 60_000));
  return warn(
    "auth",
    `a sign-in failed at ${active.at} (reason ${active.reason}); ai-4-snow refuses sign-ins for another ${minutes} min`,
    "fix the cause with the user first (repeated failed sign-ins can lock the account)",
    { instance: name },
  );
}
