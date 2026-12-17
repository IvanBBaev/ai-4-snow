// The person's terminal, for a passphrase (B-913; OD-53 I4-U9, OD-77 E17-Q8): the refusals before any prompt (Windows,
// CI, stdin that is no terminal, no reader), the harness markers that only warn, and the unlock of a sitting: three
// passphrases at most, the third wrong one pausing every open frame (B-920's path), as a sitting that ends after a wrong
// one does; and whether a generated passphrase may be shown (sharedScreen). These are accident guards: the passphrase is
// the only factor, and the pause is an alarm, not a limit on guessing.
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
  readSecret?: (prompt: string, options?: { alternateScreen?: boolean }) => Promise<string>;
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

/**
 * Why another process of the account may read what this terminal shows, or null: a multiplexer (its panes can be
 * captured), a terminal whose text another process can read through its own command line, an editor's terminal (its
 * agents read it), a known harness, or no TERM (or TERM=dumb), which says nothing of an alternate screen. No passphrase
 * is generated and shown there: the person types one of their own, which is never shown. A terminal read only through
 * its scripting (AppleScript, a Python API that asks first) is not on the list, nor is a TERM without an alternate screen.
 */
export function sharedScreen(env: Readonly<Record<string, string | undefined>>): string | null {
  const set = (name: string) => (env[name] ?? "") !== "";
  if (set("TMUX")) return "tmux runs this terminal (TMUX is set), and another process can capture its pane";
  if (set("STY")) return "GNU screen runs this terminal (STY is set), and another process can capture its window";
  if (set("ZELLIJ")) return "Zellij runs this terminal (ZELLIJ is set), and another process can dump its pane";
  if (set("WEZTERM_PANE")) return "this is a WezTerm pane (WEZTERM_PANE is set), whose text another process can read";
  if (set("KITTY_WINDOW_ID")) return "this is a kitty window (KITTY_WINDOW_ID is set), whose text another process can read when its remote control is on";
  if (env.TERM_PROGRAM === "vscode" || env.TERM_PROGRAM === "zed")
    return `this is an editor's terminal (TERM_PROGRAM is ${env.TERM_PROGRAM}), which its agents can read`;
  if ((env.TERMINAL_EMULATOR ?? "").startsWith("JetBrains")) return "this is an editor's terminal (a JetBrains TERMINAL_EMULATOR), which its agents can read";
  const marker = HARNESS_MARKERS.find(set);
  if (marker) return `${marker} is set: an agent's harness may be reading this terminal`;
  if (!set("TERM") || env.TERM === "dumb") return "TERM is not set, or is dumb, so no alternate screen is known";
  return null;
}

/** How many wrong passphrases a sitting allows before every open frame pauses. */
export const MAX_TRIES = 3;

export interface UnlockAtTerminal extends TerminalFacts {
  dir: string;
  /** Prints one warning line (stderr). */
  warn(line: string): void;
  /**
   * B-920's path: pauses every open frame with this reason, journaled; called once, after the third wrong passphrase or
   * when a sitting ends without the right one after a wrong one.
   */
  pause(reason: PauseReason): Promise<void>;
  /** Files' rules (tests only). */
  privacy?: PrivacyOptions;
}

/**
 * The unlock of a sitting: the person's terminal only, up to three passphrases; the third wrong one pauses every open
 * frame and refuses. A sitting that ends after a wrong passphrase without the right one (a cancel, an over-long line, a
 * lost terminal) pauses too, so a cancel never starts the count again. A refusal before the first prompt writes nothing.
 */
export async function unlockAtTerminal(at: UnlockAtTerminal): Promise<KeyObject> {
  const problem = terminalProblem(at);
  if (problem) throw new UsageError(`the approval key is not unlocked: ${problem}`);
  if (!(await loadKey(at.dir, at.privacy))) throw new ConfigError("no approval key yet", "the person runs `ai-4-snow approval-key init` in their own terminal");
  for (const line of markerWarnings(at.env)) at.warn(line);
  let wrong = 0;
  try {
    while (wrong < MAX_TRIES) {
      const passphrase = await at.readSecret!("Approval passphrase: ");
      const key = await unlockKey(at.dir, passphrase, at.privacy);
      if (key) return key;
      wrong += 1;
      if (wrong < MAX_TRIES) at.warn(`wrong passphrase (${wrong} of ${MAX_TRIES})`);
    }
  } catch (error) {
    if (wrong > 0) await at.pause("passphrase");
    throw error;
  }
  await at.pause("passphrase");
  throw new InputError(`${MAX_TRIES} wrong passphrases: every open frame is paused`, "the person resumes it with a signed `ai-4-snow story frame resume`");
}
