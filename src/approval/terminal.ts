// The person's terminal, for a passphrase (B-913; OD-53 I4-U9, OD-77 E17-Q8): the refusals before any prompt (Windows,
// CI, stdin that is no terminal, no reader), the harness markers that only warn, and the unlock of a sitting: three
// passphrases at most, the third wrong one pausing every open frame (B-920's path). These are accident guards: the
// passphrase is the only factor.
import type { KeyObject } from "node:crypto";
import { ConfigError, InputError, UsageError } from "../errors.js";
import type { PauseReason } from "../story/types.js";
import { loadKey, unlockKey } from "./key-file.js";
import type { PrivacyOptions } from "./key-file.js";

/** What the person's terminal must be for a passphrase (B-913's rule): the reasons it is not, or null. */
export interface TerminalFacts {
  env: Readonly<Record<string, string | undefined>>;
  platform: string;
  stdinIsTTY: boolean;
  readSecret?: (prompt: string) => Promise<string>;
}

/** Story-v1 reads the passphrase on POSIX terminals only (OD-77 E17-Q8). */
export const WINDOWS_REFUSAL =
  "story-v1 reads the approval passphrase on macOS and Linux terminals only: on Windows, run ai-4-snow under WSL; B-992 adds the Windows console (CONIN$) before rung-4";

/** The refusal of a passphrase prompt outside the person's terminal (accident guards, OD-53 I4-U9), or null. */
export function terminalProblem(facts: TerminalFacts): string | null {
  if (facts.platform === "win32") return WINDOWS_REFUSAL;
  if (["CI", "GITHUB_ACTIONS"].some((name) => (facts.env[name] ?? "") !== "")) return "CI or GITHUB_ACTIONS is set: the passphrase is never asked for in CI";
  if (!facts.stdinIsTTY) return "stdin is not a terminal: the passphrase is asked for only in the person's own terminal";
  if (!facts.readSecret) return "no terminal reader: the passphrase is asked for only in the person's own terminal";
  return null;
}

/** Known agent harnesses' markers (the first is Claude Code's): a warning, not a refusal; the passphrase is the only factor. */
export const HARNESS_MARKERS = ["CLAUDECODE"] as const;

export function markerWarnings(env: Readonly<Record<string, string | undefined>>): string[] {
  return HARNESS_MARKERS.filter((name) => (env[name] ?? "") !== "").map(
    (name) => `${name} is set: an agent's harness may be running this terminal; type the passphrase only if you, the person, started this command`,
  );
}

/** How many wrong passphrases a sitting allows before every open frame pauses. */
export const MAX_TRIES = 3;

export interface UnlockAtTerminal extends TerminalFacts {
  dir: string;
  /** Prints one warning line (stderr). */
  warn(line: string): void;
  /** B-920's path: pauses every open frame with this reason, journaled; called once, after the last wrong passphrase. */
  pause(reason: PauseReason): Promise<void>;
  /** Files' rules (tests only). */
  privacy?: PrivacyOptions;
}

/**
 * The unlock of a sitting: the person's terminal only, up to three passphrases; the third wrong one pauses every open
 * frame and refuses. A refusal before the first prompt writes nothing.
 */
export async function unlockAtTerminal(at: UnlockAtTerminal): Promise<KeyObject> {
  const problem = terminalProblem(at);
  if (problem) throw new UsageError(`the approval key is not unlocked: ${problem}`);
  if (!(await loadKey(at.dir, at.privacy))) throw new ConfigError("no approval key yet", "the person runs `ai-4-snow approval-key init` in their own terminal");
  for (const line of markerWarnings(at.env)) at.warn(line);
  for (let tries = 1; tries <= MAX_TRIES; tries++) {
    const passphrase = await at.readSecret!("Approval passphrase: ");
    const key = await unlockKey(at.dir, passphrase, at.privacy);
    if (key) return key;
    if (tries < MAX_TRIES) at.warn(`wrong passphrase (${tries} of ${MAX_TRIES})`);
  }
  await at.pause("passphrase");
  throw new InputError(`${MAX_TRIES} wrong passphrases: every open frame is paused`, "the person resumes it with a signed `ai-4-snow story frame resume`");
}
