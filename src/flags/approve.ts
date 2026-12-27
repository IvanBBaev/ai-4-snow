// `--approve <hash>` (B-931, APPROVE-HASH; OD-47 Q4, OD-53 I4-Q12; B-919's flag file, Variant B): a write
// outside a story runs only with the approveHash of what it sends (src/approve-hash.ts), the hash that
// `run --write --dry-run` and `check --write` print. `src/cli.ts` calls refuseApprove in `dispatch`, for `run` and
// `check`, before anything is read (FIX-178: before the profiles its checks read too); src/commands/ calls the rest:
// approveGate once B-017's input and the verdict exist, before anything is printed or sent; approveFields in the
// dry run's and check's documents, from the same object.
// `check --write` builds the run's input offline here (checkInput), as `run` builds it, so both print one hash.
//
// The hash is an accident guard: it binds the content the person saw (the script, every --file, the flags, the
// instance and the target), so a change after the dry run is refused with zero requests. It is no proof that a
// person approved: the agent can pass the flag. A person's signature exists only in stories.
//
// No approval unlocks a never block (B-019; OD-52 I4-F2: the never list is never cut, on every profile; OD-42 D6: "no
// flag unlocks this"). For a verdict the never list blocks, this file asks for no hash, prints none (nor B-017's
// inputHash, the part a hash is computed from) and reads no --approve: the run judges the script again, so its never
// block refuses the script whatever hash was issued before the list blocked it.

import {
  APPROVE_PARTS,
  APPROVE_VALUE,
  approveBinding,
  approveHash,
  approves,
  type ApproveBinding,
  type ApprovePart,
  type PartManifests,
} from "../approve-hash.js";
import { loadInstance, type Env } from "../config.js";
import { CliError, ConfigError, EXIT, UsageError } from "../errors.js";
import { inputHash, inputRecord, POSTED_NONCE, POSTED_RUN_ID, type InputFile, type InputRecord } from "../input-hash.js";
import { readLive } from "../knowledge/identity.js";
import { knowledgeDir } from "../knowledge/store.js";
import type { FileGuardOptions } from "../local-file.js";
import type { WriteTargets } from "../analyzer/types.js";
import { attributionTrailer, policyTrail, sanitiseReason, type WrapHooks } from "../protocol.js";
import { postedScript } from "../runner.js";
import { readParamFiles } from "../script-input.js";
import { packageVersion } from "../version.js";

/** `--approve`'s help line, which `src/cli/options.ts` lists in `OPTION_HELP`, so in `run --help` (as B-233's `TIMEOUT_HELP`). */
export const APPROVE_HELP = "Send a write only if <hash> is the approveHash of what it sends (--dry-run prints it)";

/** What `check --approve` is told (also by the parser, which refuses the flag for check). */
export const CHECK_TAKES_NO_APPROVE = "check takes no --approve: it prints the approveHash that run --write --approve <hash> checks";

/**
 * B-275: a write's wrapper carries the never list's copy (B-034), so its dry run with --show-wrapped is above the default
 * stdout budget: the posted text is then in the spill file, not on stdout.
 */
const SHOWN_ABOVE_BUDGET = "above the stdout budget it is in the file that out names, which you can read, or a larger --max-stdout prints it";
/** B-275 with B-238: a dry run writes its --out file too, and --out never overwrites, nor does approveHash bind it. */
const OUT_TAKEN = "A dry run writes its --out file too: dry-run without --out, or give the approved run a new --out name.";

/**
 * The first step of `run` and `check`, called by `dispatch` before anything is read, no profile included (FIX-178):
 * `check` takes no `--approve` (it prints the hash a run checks; its parser refuses the flag first); a run takes it
 * only without `--dry-run`, as the 64 hex characters of an approveHash. Exit 64.
 */
export function refuseApprove(values: { approve?: string; "dry-run"?: boolean }, command: "run" | "check"): void {
  const given = values.approve;
  if (given === undefined) return;
  if (command === "check") throw new UsageError(CHECK_TAKES_NO_APPROVE, "ai-4-snow run --help");
  if (values["dry-run"]) {
    throw new UsageError("--approve and --dry-run exclude each other: the dry run prints approveHash, the run without --dry-run checks it");
  }
  if (!APPROVE_VALUE.test(given)) {
    throw new UsageError("--approve takes the 64 hex characters of the approveHash that run --write --dry-run or check --write printed");
  }
}

/** What the `run` and `check` handlers hand to approveGate and approveFields: B-017's input, the target, the verdict. */
export interface ApproveInput {
  command: "run" | "check";
  values: { write?: boolean; approve?: string; "dry-run"?: boolean; "show-wrapped"?: boolean; verbose?: boolean };
  /** The script as it will be sent (run) or judged (check). */
  script: string;
  /**
   * The analyzer's verdict: its mode tells a write that `--write` did not name; a script it refuses is not sendable;
   * `neverBlocked` (B-019): the never list blocks it, which no flag and no approval unlocks; `frameBlocked` (B-967):
   * the story frame it runs in refuses it, held the same way (FIX-179).
   */
  verdict: { decision: string; mode?: string; writeRefused?: boolean; neverBlocked?: boolean; frameBlocked?: boolean };
  /** The profile a run is sent to, by its name and protection only, never its credentials; check may have none. */
  profile?: { name: string; protected: boolean };
  /**
   * B-017's input of a run: its input.v0 record, built from the one read of the script and of every
   * `--file` and from the text the POST carries, and `hash`, H("input", record), the `inputHash` the
   * dry run prints and the started line keeps. The binding is checked against this, the bytes about
   * to be sent, never against a second read. `check --write` builds the same with checkInput.
   */
  input?: { hash: string; record: InputRecord } | undefined;
  /** `run --kb <build_id>`: the build it names and whether it is the instance's current one. */
  kb?: { checked: string; current: boolean };
  /**
   * B-021's warning for each `--file` read that holds hidden characters: every output that hands out the hash carries
   * them (the dry run its own), so no file is approved without its warning.
   */
  warnings?: readonly string[];
  /**
   * The parts the write has besides its input, from their adapters (B-932's selection, B-285's code): a run's
   * manifests; check, which stays offline, only names a part. No adapter exists yet, so the CLI hands in none.
   */
  parts?: PartManifests;
}

/** What approveFields adds to the dry run's and check's documents. */
export interface ApproveFields {
  /** The hash `run --write --approve` takes: of a write run would send, whose every part this document binds. */
  approveHash?: string;
  /**
   * check --write: B-017's input hash of the run it judges, the binding's input part. The dry run of a script the
   * never list or a story frame blocks: undefined, which drops B-017's inputHash from its document (undefined is not printed).
   */
  inputHash?: string;
  /** check --write of a write with a selection or code part: the parts only the dry run binds (no approveHash then). */
  dryRunBinds?: ApprovePart[];
  /** The dry run's `--kb`: the build it names and whether it is the current one. */
  kb?: { checked: string; current: boolean };
  /** check --write: B-021's warning for each `--file` with hidden characters (the dry run prints its own). */
  warnings?: string[];
  /** Undefined unless --show-wrapped or --verbose: the dry run's document then drops B-017's `wrapped` (undefined is not printed). */
  wrapped?: undefined;
}

/** Whether the run writes: `--write`, or a W or X write the analyzer found (B-255's write mode). */
function writes(input: ApproveInput): boolean {
  return Boolean(input.values.write) || input.verdict.mode === "write";
}

/** What blocks the script for good, if anything: the never list (B-019) or its story frame (B-967). No flag and no approval unlocks either. */
function heldBy(verdict: ApproveInput["verdict"]): "the never list" | "the story frame" | undefined {
  if (verdict.neverBlocked) return "the never list";
  return verdict.frameBlocked ? "the story frame" : undefined;
}

/**
 * A verdict `run` would send: no block, no refusal on a protected instance, no confirmation it waits for, and none the
 * never list or a story frame blocks, whatever its decision says.
 */
function sendable(verdict: ApproveInput["verdict"]): boolean {
  return (verdict.decision === "pass" || verdict.decision === "warn") && !verdict.writeRefused && !heldBy(verdict);
}

/** The parts the write has: a part handed in with anything but null. */
function partsOf(input: ApproveInput): ApprovePart[] {
  return APPROVE_PARTS.filter((part) => input.parts?.[part] !== undefined && input.parts[part] !== null);
}

/** The binding of the run's input as it will be sent; without B-017's input nothing can be bound, which is a bug (70). */
function bindingOf(input: ApproveInput): ApproveBinding {
  if (input.input === undefined) throw new CliError("approve: the run's input hash is missing, so nothing can be bound", EXIT.internal, "internal");
  return approveBinding(input.input.hash, input.parts ?? {});
}

/**
 * The refusal of a write that approveGate stops: a run document (B-279's precondition `approval`), exit 3, nothing
 * sent; `stopRetrying`, as for every precondition but `schema`: the same command is refused again. It carries the
 * `--file` warnings (B-021), as the dry run does.
 */
function refusal(
  input: ApproveInput,
  reason: "missing" | "mismatch" | "kb-not-current",
  message: string,
  fields: { needsUserConfirmation: boolean; next: string; approveHash?: string },
): CliError {
  return new CliError(`Not sent: ${message}; nothing was sent`, EXIT.notSent, "precondition", undefined, {
    instance: input.profile?.name ?? "",
    ran: "no",
    returned: false,
    logs: [],
    durationMs: 0,
    precondition: { kind: "approval", message, detail: { reason } },
    ...fields,
    stopRetrying: true,
    ...(input.warnings?.length ? { warnings: [...input.warnings] } : {}),
  });
}

/**
 * `run`'s gate, once B-017's input and the verdict exist and before anything is printed or sent: a write run would
 * send (`--write`, or a write the analyzer found) goes only with `--approve <approveHash>` of its input as it will
 * be sent, B-017's input from the one read of the script and of every `--file`. Without it: exit 3,
 * `needsUserConfirmation: true` and the hash; with another hash, or one computed without a part the write has: exit
 * 3, `needsUserConfirmation: true` and no new hash; with a `--kb` build that is not the current one, whatever
 * `--approve` says: exit 3, `needsUserConfirmation: false`. A dry run, `check`, and a script the analyzer or a
 * protected instance refuses (their refusals follow this call) pass; `--approve` on a run that writes nothing exits 64.
 * A script the never list or its story frame blocks passes first, before `--approve` is read: its refusal is the run's
 * block, whatever hash is given (B-019; OD-52 I4-F2, OD-42 D6; a frame's: FIX-179).
 */
export function approveGate(input: ApproveInput): void {
  if (input.command !== "run" || input.values["dry-run"]) return;
  const held = heldBy(input.verdict);
  if (held) {
    // The block follows this call only for decision `block`, which the policy gives every never and frame block; any other
    // decision would let the run go on to the POST, so that bug is refused here, fail closed.
    if (input.verdict.decision !== "block") {
      throw new CliError(
        `approve: ${held} blocks this script, but the verdict's decision is "${input.verdict.decision}", which is a bug; no approval unlocks its block, so nothing was sent`,
        EXIT.internal,
        "internal",
      );
    }
    return;
  }
  if (!sendable(input.verdict)) return;
  if (!writes(input)) {
    if (input.values.approve !== undefined) {
      throw new UsageError("--approve binds a write: this run writes nothing (no --write, and the analyzer found no write); drop --approve");
    }
    return;
  }
  const name = input.profile?.name ?? "";
  if (input.kb && !input.kb.current) {
    throw refusal(
      input,
      "kb-not-current",
      `knowledge build ${input.kb.checked} is not the current build of "${name}": a write outside a story is approved only with the checks of the current build`,
      {
        needsUserConfirmation: false,
        next: `Look the names up in the current knowledge (ai-4-snow kb status -i ${name} prints its buildId), then dry-run the write again with --kb and that buildId, or without --kb.`,
      },
    );
  }
  const binding = bindingOf(input);
  const given = input.values.approve;
  if (given === undefined) {
    throw refusal(input, "missing", "a write outside a story runs only with --approve and the approveHash of what it sends", {
      needsUserConfirmation: true,
      approveHash: approveHash(binding),
      next:
        `Show the user the script, the files it passes and the instance (the same command with --dry-run --show-wrapped prints what is sent; ${SHOWN_ABOVE_BUDGET}) and end your turn; ` +
        `only if they approve it, run the same command again with --approve <approveHash>. ${OUT_TAKEN}`,
    });
  }
  if (!approves(given, binding)) {
    throw refusal(
      input,
      "mismatch",
      "--approve does not match this run: the script, a file it passes, a bound flag, the instance or the target changed since that hash was computed",
      {
        needsUserConfirmation: true,
        next:
          `Show the user what this run sends now (the same command with --dry-run --show-wrapped instead of --approve prints it and its approveHash; ${SHOWN_ABOVE_BUDGET}) and end your turn; ` +
          `only if they approve it, run it again with --approve and that hash. ${OUT_TAKEN}`,
      },
    );
  }
}

/**
 * The fields B-931 adds, from the object approveGate was given. The dry run: `approveHash` for a write it would send
 * (none while its `--kb` build is not the current one, which the run refuses), `kb` for `--kb`, and B-017's `wrapped`
 * only with `--show-wrapped` or `--verbose` (else `wrapped: undefined`, which the spread drops); for a script the never
 * list or a story frame blocks, no approveHash and `inputHash: undefined`, which drops B-017's: no output hands out what an approval of
 * it is computed from. `check --write`, which stays offline: B-017's `inputHash` and the dry run's `approveHash` for
 * the same input, or, for a write with a selection or code part, `dryRunBinds` instead: only the dry run binds those
 * parts; and the `--file` warnings. Neither for a script it refuses, the never list's and a frame's included.
 */
export function approveFields(input: ApproveInput): ApproveFields {
  const write = writes(input) && sendable(input.verdict);
  if (input.command === "check") {
    const warnings = input.warnings?.length ? { warnings: [...input.warnings] } : {};
    if (!input.values.write || !write || input.input === undefined) return warnings;
    const pending = partsOf(input);
    const bound = pending.length ? { dryRunBinds: pending } : { approveHash: approveHash(approveBinding(input.input.hash)) };
    return { inputHash: input.input.hash, ...bound, ...warnings };
  }
  const shown = Boolean(input.values["show-wrapped"] || input.values.verbose);
  return {
    ...(heldBy(input.verdict) ? { inputHash: undefined } : {}),
    ...(input.kb ? { kb: { checked: input.kb.checked, current: input.kb.current } } : {}),
    ...(write && (!input.kb || input.kb.current) ? { approveHash: approveHash(bindingOf(input)) } : {}),
    ...(shown ? {} : { wrapped: undefined }),
  };
}

/**
 * `check --file` (B-931): only with `--write`, whose approveHash binds it, so a check without a write flag reads no
 * other file; never with `--raw` (as run); read once, as run reads it, through the local-file guard, with B-021's
 * warning for each file that holds hidden characters.
 */
export function checkFiles(
  values: { file?: string[]; write?: boolean; raw?: boolean },
  guard: FileGuardOptions,
): { params: Record<string, string>; files: InputFile[]; warnings: string[] } | undefined {
  if (!values.file?.length) return undefined;
  if (!values.write) throw new UsageError("check takes --file only with --write, to bind it into the write's approveHash; run --dry-run binds it for any run");
  if (values.raw) throw new UsageError("--file needs the wrapper (A4S.params); drop --raw");
  return readParamFiles(values.file, guard);
}

/** What of the analyzer's verdict the wrapper's hooks are built from. */
export interface RunVerdict {
  mode: "read" | "write";
  schemaAssertions?: Record<string, string[]>;
  writeTargets?: WriteTargets;
  forced: readonly string[];
  suppressed: readonly { rule: string }[];
  allowed: readonly string[];
  warned: readonly string[];
}

/**
 * The wrapper's hooks of a run, as `run` posts it and `check --write` binds it (B-017): the
 * result cap, the schema assertion (B-613), the read-only wrapper of a protected instance (B-227)
 * and, in write mode (B-255: `--write`, or a W or X finding), the never list's check of the
 * literal write targets before line 1 (B-034).
 */
export function runHooks(verdict: RunVerdict, run: { maxResult: number; protected: boolean; write: boolean }): WrapHooks {
  const write = run.write || verdict.mode === "write";
  return {
    maxResult: run.maxResult,
    ...(verdict.schemaAssertions ? { schema: verdict.schemaAssertions } : {}),
    ...(run.protected ? { readOnly: true } : {}),
    ...(write ? { write: true, ...(verdict.writeTargets ? { targets: verdict.writeTargets } : {}) } : {}),
  };
}

/** What `check --write` knows of the run it judges: what run's B-017 block builds the input from. */
export interface CheckRun {
  /** The instance check judges for (-i, or the default): its profile and its live.json are read here. */
  instance: { name: string; env: Env; home: string };
  script: string;
  /** Every `--file` from its one read (checkFiles), or none. */
  files?: { params: Record<string, string>; files: readonly InputFile[] } | undefined;
  values: { scope?: string; raw?: boolean; write?: boolean; rollback?: boolean; "no-rollback"?: boolean; reason?: string; ticket?: string };
  /** The policy flags the verdict was judged with. */
  flags: { write: boolean; allow: readonly string[]; force: boolean; allowProtected: boolean; allowHeavy?: boolean };
  timeoutMs: number;
  /** The result cap in characters of JSON (`--max-result`, else the default). */
  maxResult: number;
  verdict: RunVerdict & { engine: string };
  /** The scope the analyzer judged for. */
  scope: string;
}

/**
 * B-017's input of the run `check --write` judges, built offline as the run handler builds it: the posted form with
 * B-017's fixed nonce and run id (the wrapper, its read-only form, result cap and schema checks, the `--file`
 * parameters and the trailer), the flags as the run uses them, and the instance as its profile names it. Undefined
 * when the profile does not load (a run of it could not go either), so check then prints no approveHash.
 */
export function checkInput(run: CheckRun): { hash: string; record: InputRecord } | undefined {
  let profile;
  try {
    profile = loadInstance(run.instance.name, run.instance.env);
  } catch (error) {
    if (error instanceof ConfigError) return undefined;
    throw error;
  }
  const { values } = run;
  const rollback = values.write ? !values["no-rollback"] : Boolean(values.rollback);
  const options = {
    ...(values.scope ? { scope: values.scope } : {}),
    rollback,
    raw: Boolean(values.raw),
    timeoutMs: run.timeoutMs,
    ...(run.files ? { params: run.files.params } : {}),
  };
  const hooks = runHooks(run.verdict, { maxResult: run.maxResult, protected: profile.protected, write: run.flags.write });
  // As run's ticketOf and attributionOf: --ticket, else a protected profile's waiver as "waived".
  const ticket = sanitiseReason(values.ticket ?? "") || (profile.protected && profile.ticketWaiver ? "waived" : undefined);
  // B-273: the same policy trail as run's.
  const policy = policyTrail(run.verdict);
  const trailer = attributionTrailer({
    version: packageVersion(),
    command: "run",
    id: POSTED_RUN_ID,
    reason: values.reason,
    ticket,
    ...(policy ? { policy } : {}),
  });
  const posted = postedScript(run.script, POSTED_NONCE, { ...options, hooks, trailer }, profile.protected);
  const host = new URL(profile.baseUrl).host;
  const live = readLive(knowledgeDir(profile.name, run.instance.home));
  const record = inputRecord({
    script: run.script,
    posted,
    files: run.files?.files ?? [],
    flags: {
      ...run.flags,
      rollback,
      raw: Boolean(values.raw),
      timeoutMs: run.timeoutMs,
      maxResult: run.maxResult,
      scope: run.scope,
      reason: sanitiseReason(values.reason ?? ""),
      ticket,
    },
    instance: {
      host,
      user: profile.user,
      protected: profile.protected,
      ...(live?.host === host.toLowerCase() ? { instanceId: live.instanceId } : {}),
    },
    sysScope: options.scope ?? "global",
    versions: { cli: packageVersion(), analyzer: run.verdict.engine },
  });
  return { hash: inputHash(record), record };
}
