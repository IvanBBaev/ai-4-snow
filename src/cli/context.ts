// What every command module gets: the types of the CLI's seams, the context dispatch builds, and the two ways to print.
// `kb` loads this module, so it imports no http, session or runner module but for types (test/import-boundary.test.js).
import type { PolicyContext } from "../analyzer/policy/prerun.js";
import type { Env, InstanceProfile } from "../config.js";
import { classOf } from "../flags/add.js";
import type { ApproveInput } from "../flags/approve.js";
import { isBrokenPipe } from "../errors.js";
import type { LockOptions } from "../lock.js";
import { render, type Output } from "../output.js";
import type { Frame } from "../story/frame.js";
import type { Invocation } from "../invocation.js";
import type { FetchLike } from "../session.js";
import type { StoryDeps } from "../story/types.js";
import type { OptionName, OPTIONS } from "./options.js";

export interface TextSink {
  write(chunk: string): unknown;
}

export interface CliIo {
  stdout: TextSink;
  stderr: TextSink;
  stdin: AsyncIterable<string | Uint8Array>;
  stdinIsTTY: boolean;
  stdoutIsTTY: boolean;
  stderrIsTTY: boolean;
}

export interface CliDeps {
  fetchImpl: FetchLike;
  /**
   * Milliseconds since the epoch, like Date.now; absent: Date.now, resolved once in main(). A test
   * seam (a fake clock): bin.ts wires none, and no variable or option reaches it.
   */
  now?: () => number;
  env: Env;
  platform: NodeJS.Platform;
  /** Working folder for the ./.ai4snow/out fallback; defaults to process.cwd(). */
  cwd?: () => string;
  /** Fires on SIGINT/SIGTERM/SIGHUP: the session logs out and reports failure "interrupted". */
  signal?: AbortSignal;
  /**
   * Node's own command-line flags (`process.execArgv`, set by bin.ts); a protected instance
   * refuses the risky ones (OD-30). Absent: none, so a test runner's own flags never count.
   */
  execArgv?: readonly string[];
  /**
   * The frame context `run` hands the analyzer (B-967's policy context): a test seam until B-948's guard sets it from an
   * open frame. A frame judges by its own list: it refuses every write, and a read it lists may pass that EXEC-UNMODELED
   * blocks elsewhere. No variable or option reaches it.
   */
  frameContext?: NonNullable<PolicyContext["frame"]>;
  /** The story seam (B-919; OD-51 I4-Q4): set only by tests and the eval harness; no variable, flag or file reaches it. */
  story?: StoryDeps;
  /**
   * The terminal reader (B-913: a passphrase from the controlling terminal, echo off; `alternateScreen`
   * for a prompt that shows a secret): the one seam bin.ts wires, to src/approval/passphrase.js loaded
   * on first use; tests replace it. No variable or option reaches it.
   */
  readSecret?: (prompt: string, options?: { alternateScreen?: boolean }) => Promise<string>;
  /** Waits `ms` milliseconds: a test seam (a fake clock's sleep) that no variable or option reaches. */
  sleep?: (ms: number) => Promise<void>;
  /** The file calls of CliFs (absent: node:fs's own): a test seam for injected faults that no variable or option reaches. */
  fs?: CliFs;
  /** Whether a process id is alive, as lock.ts asks (absent: its processAlive): a test seam no variable or option reaches. */
  processAlive?: (pid: number) => boolean;
  /** Options of the journal's lock (its wait, clock and file calls; FIX-076): a test seam no variable or option reaches. */
  historyLock?: LockOptions;
  /**
   * The approval key's folder (B-913): tests inject it; absent, B-913 takes the OS default under
   * os.userInfo().homedir, which no AI4SNOW_* or XDG variable moves (OD-53 I4-U9). No variable or
   * option reaches it.
   */
  approvalKeyDir?: string;
  /**
   * Sees a copy (structuredClone) of the ApproveInput that approveGate and approveFields are given,
   * just before the gate (B-017: a run's carries B-017's input): a test seam that only observes, so
   * a change to the copy changes nothing and the gate still decides. No variable or option reaches it.
   */
  observeApproval?: (input: ApproveInput) => void;
  /**
   * Sees a copy (structuredClone) of the invocation dispatch acts on, right after the parse (B-142): a test seam that
   * only observes, so a change to the copy changes nothing. No variable or option reaches it.
   */
  observeInvocation?: (invocation: Invocation) => void;
  /**
   * How the shell started this process (FIX-085): the name of the file it ran (`path.basename(process.argv[1])`), and
   * whether that file is this package's own `build/bin.js`, which the Windows `.cmd` and `.ps1` shims and `node
   * build/bin.js` run. bin.ts sets it from `process.argv[1]`; no variable or option reaches it. Absent, the person's
   * commands refuse.
   */
  invokedAs?: { name: string; ownBin: boolean };
}

/**
 * The file calls a test may replace through CliDeps.fs: node:fs's synchronous, descriptor-level
 * ones that src/fs/ makes, and readSync for bounded reads; nothing else of node:fs.
 */
export type CliFs = Pick<
  typeof import("node:fs"),
  "openSync" | "readSync" | "writeSync" | "fsyncSync" | "closeSync" | "fstatSync" | "lstatSync" | "renameSync" | "unlinkSync" | "mkdirSync"
>;

/** CliDeps once main() has resolved the defaults: every handler and helper sees a clock. */
export type ResolvedDeps = CliDeps & { now: () => number };
export type Values = {
  [K in OptionName]?: (typeof OPTIONS)[K] extends { multiple: true } ? string[] : (typeof OPTIONS)[K]["type"] extends "string" ? string : boolean;
};

export interface Context {
  /** Positional arguments after the command name. */
  args: string[];
  values: Values;
  io: CliIo;
  deps: ResolvedDeps;
  /** The data folder: knowledge, history, spill files, locks (see paths.ts). */
  home: string;
  /** A progress line on stderr: a TTY only, never with --quiet. */
  progress: (line: string) => void;
  /** What bringing the data classes up to date did before the command (B-271): on stderr already, and in the `warnings` of a run, a probe and a discover. */
  classWarnings: readonly string[];
  /** The frame a run reads in: set by the run guard (runFrame, B-948's); absent outside a frame. */
  frame?: Frame;
}

/** Writes to a sink; a closed pipe is ignored so it never changes the exit code. */
export function write(sink: TextSink, text: string): void {
  try {
    sink.write(text);
  } catch (error) {
    if (!isBrokenPipe(error)) throw error;
  }
}

export function print(ctx: Context, output: Output): void {
  write(ctx.io.stdout, render(output, { pretty: ctx.values.pretty, verbose: ctx.values.verbose, ascii: ctx.values.ascii }));
}

/** B-271: the class, role and policy in force for the profile (src/flags/add.ts). */
export function classStateOf(ctx: Context, profile: Pick<InstanceProfile, "name">): ReturnType<typeof classOf> {
  return classOf(profile.name, ctx.deps.env, ctx.home, ctx.deps.now);
}

/** A command's handler: what its module in src/commands/ exports. `called` names the command in the error envelope; a row refines it (`story <verb>`). */
export type Handler = (ctx: Context, called: { command: string }) => Promise<number> | number;
