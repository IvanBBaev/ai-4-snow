// The approval's own command line, run in the person's terminal (B-902 stub; B-913 fills it).
import { notBuilt } from "../story/types.js";

/** What the CLI's `approval-key` row hands the verb (B-919's seams): the person's terminal and the key's folder. */
export interface ApprovalCliContext {
  stdout: { write(chunk: string): unknown };
  stderr: { write(chunk: string): unknown };
  /** Whether stdin is the person's terminal (B-913 refuses without one). */
  stdinIsTTY: boolean;
  /** Prints the verb's one JSON document as every command does (`--pretty`, `--ascii`, `--verbose`). */
  print(document: { v: 1; command: string; ok: boolean; [field: string]: unknown }): void;
  /** The CLI's environment (CI, GITHUB_ACTIONS and harness markers; tests inject it), never process.env read directly. */
  env: Readonly<Record<string, string | undefined>>;
  /** The platform (the Windows ACL check); tests inject it. */
  platform: string;
  /** The terminal reader (CliDeps.readSecret); absent under tests that inject none: B-913 then refuses. */
  readSecret?: (prompt: string) => Promise<string>;
  /** The key's folder (CliDeps.approvalKeyDir, tests only); absent: B-913's pinned OS default. */
  approvalKeyDir?: string;
  /** Milliseconds since the epoch. */
  now: () => number;
}

export interface ApprovalCliApi {
  /** Runs `ai-4-snow approval-key init|show`; returns the exit code. */
  runApproval(argv: readonly string[], context?: ApprovalCliContext): Promise<number>;
}

export const runApproval: ApprovalCliApi["runApproval"] = () => notBuilt("B-913");
