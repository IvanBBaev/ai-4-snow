// How long a run waits, and the way its POST goes (B-919's flag file for B-233, then B-023,
// Variant B): the --timeout bounds, their check and their help text, and sendRun and sendProbe,
// the only ways the CLI's run and probe reach the runner. The cancel after an unknown outcome is
// the runner's (B-233): it must go within the session, before the sign-out.
//
// B-023 (SINGLE-FLIGHT) adds what goes around a POST. Once a command's POST is handed to the
// transport it prints one stderr line, `--quiet` included: `run` and `probe --capabilities` at their
// script's POST (the runner's onPostSent), a plain `probe` and `doctor --online` at their sign-in,
// their only POST (sendProbe's own fetch). A `run` holds an in-flight lock per instance key and
// script hash, B-022's lock under `<data>/state/<instance-key>/inflight/<hash>/`, from before its
// sign-in until its outcome is final, with the run's timeout plus 60 s as its TTL. A dead holder
// does not free it before then: its POST may still run on the instance. The same script on the same
// instance meanwhile exits 2 `busy` with `inFlight`, nothing sent. A write run also writes a durable
// marker, `<data>/state/<instance-key>/unresolved/<runId>`, under that lock before its sign-in.
// Both are taken here, never through a POST hook (Am1, the planner's triage, approved), so every
// refusal sends nothing and no POST goes without its marker. A run that ended before its POST was
// handed over removes it with the rest of its final outcomes; an unknown one keeps it, and it never
// expires: only `history resolve` once B-921 builds it, and until then the user, by hand, after
// checking on the instance whether the write applied; never a lock's TTL. While it exists the same
// script on that instance exits 3 `unresolved`, nothing sent, also when the lock cannot be taken.
// Otherwise a data folder the run cannot use refuses it (`io`): `next` names the path to fix, and
// AI4SNOW_DATA only where permissions refuse a write, once this folder's markers are settled. A
// finished run removes the files its lock left, so the folders hold only runs in flight, killed
// runs and unresolved writes.
//
// FIX-172 adds the check of a story write (B-023's step 4), storyUnresolved: any marker of the
// instance and account refuses it, whatever script it guards. Nothing calls it yet, as no story
// write exists: B-917 and B-922 must.
//
// B-024 (WRITE-AHEAD-STRICT) puts the run's `started` line between the flight and the sign-in: the
// run handler's write-ahead, which sendRun calls once the lock is taken, the markers are read and a
// write's marker is on disk. So `busy`, `unresolved` and B-023's `io` come first and write no
// `started` line, and a line that must exist first and cannot be written refuses the run with `io`,
// nothing sent, its flight landed as `ran: "no"`: a write's marker goes with the lock. sendRun
// requires that write-ahead (a run without it throws before the flight), and refuses a nonce that
// B-020's runScript would refuse before the flight too, so neither holds or writes anything.

import { createHash, randomBytes } from "node:crypto";
import * as nodeFs from "node:fs";
import path from "node:path";
import type { InstanceProfile } from "../config.js";
import { UsageError, isBrokenPipe } from "../errors.js";
import { instanceKey } from "../identity.js";
import { acquireLock, LOCK_GRACE_MS, LockBusyError, retryFs, type Lock, type LockInfo } from "../lock.js";
import type { IoDetail } from "../output.js";
import {
  DEFAULT_TIMEOUT_MS,
  nonceProblem,
  NOT_RUN,
  probe,
  PROBE_TIMEOUT_MS,
  runScript,
  type ExecResult,
  type PostHooks,
  type PostInfo,
  type ProbeResult,
  type ProbeScript,
  type Ran,
  type RunOptions,
  type RunResult,
  type SessionOptions,
} from "../runner.js";
import type { FetchLike } from "../session.js";

/** `--timeout` bounds (OD-23 Q6): a load balancer cuts a request at 5 minutes, so a run waits 290 s at most. */
const MIN_TIMEOUT_SEC = 1;
const MAX_TIMEOUT_SEC = 290;

/** `--timeout`'s help line, for `--help` and `run --help` (B-233). */
export const TIMEOUT_HELP = `Give up waiting after this long (default ${DEFAULT_TIMEOUT_MS / 1000}, ${MIN_TIMEOUT_SEC}-${MAX_TIMEOUT_SEC})`;

/** `run --timeout <seconds>` (default 110): outside the bounds a usage error, before the script is read or anything sent. */
export function timeoutSeconds(values: { timeout?: string }): number {
  const timeoutSec = values.timeout ? Number(values.timeout) : DEFAULT_TIMEOUT_MS / 1000;
  if (!(timeoutSec >= MIN_TIMEOUT_SEC && timeoutSec <= MAX_TIMEOUT_SEC)) {
    throw new UsageError(`--timeout must be between ${MIN_TIMEOUT_SEC} and ${MAX_TIMEOUT_SEC} seconds`);
  }
  return timeoutSec;
}

/**
 * What a command's way to the runner knows of its call (B-919, for B-023): the command, its
 * history id, whether it writes, and the CLI's stderr for the early line.
 */
export interface PostContext {
  command: "run" | "probe" | "doctor" | "discover";
  /** The command's history id (run, probe, discover); doctor's own for its sign-in. */
  id: string;
  /** `--write`, or a verdict whose mode is `write` (run only; the others never write). */
  writeMode: boolean;
  stderr: { write(chunk: string): unknown };
  /**
   * `run` only, where it is required (B-024, `RunPostContext`): its write-ahead, the run's
   * `started` line, which sendRun calls once the flight is held (the lock taken, the markers read,
   * a write's marker on disk) and before the sign-in. A refusal it returns sends nothing, and the
   * flight lands as `ran: "no"`, so a write's marker goes with the lock. B-023's refusals come
   * before it, so they write no `started` line.
   */
  ahead?: () => AheadRefusal | undefined;
}

/** sendRun's context: a run's, whose write-ahead is required, so that no run goes without its `started` line (B-024). */
export type RunPostContext = PostContext & { command: "run"; ahead: () => AheadRefusal | undefined };

/** A run's `started` line that had to be written and could not (B-227, B-024): `io`, nothing sent. */
export interface AheadRefusal {
  message: string;
  io: IoDetail & { retryable?: boolean };
}

/** `history --help`'s note on an unresolved write (B-023): how the user settles it until B-921 builds `history resolve`. */
export const UNRESOLVED_HELP =
  '\nAfter run\'s exit 3 "unresolved" (a write of the script with an unknown outcome; B-023), until history resolve\n' +
  "is built (B-921): the user checks on the instance, with a read-only script, whether that write applied, then\n" +
  "the user removes its marker, state/<instance-key>/unresolved/<runId> in the data folder that ai-4-snow --help\n" +
  "names. Never an agent.\n";

/** The advice of the early line, and of `discover`'s progress (B-023). */
export const KEEP_READING = "If your tool returns before this ends, do not start it again: keep reading this command's output.";

/** The early line (B-023): `ai-4-snow: <command> <id> sent at <hh:mm:ss>Z; waiting up to <n> s.` and the advice. */
export function sentLine(command: string, id: string, at: number, timeoutMs: number): string {
  return `ai-4-snow: ${command} ${id} sent at ${new Date(at).toISOString().slice(11, 19)}Z; waiting up to ${Math.round(timeoutMs / 1000)} s. ${KEEP_READING}\n`;
}

/** Writes to the CLI's stderr; a closed pipe never changes an outcome. */
function tell(stderr: PostContext["stderr"], text: string): void {
  try {
    stderr.write(text);
  } catch (error) {
    if (!isBrokenPipe(error)) throw error;
  }
}

/** The run in flight that a `busy` refusal names (B-023): its history id when its record could be read, its start and its lock's end at the latest. */
export interface InFlight {
  runId?: string;
  since: string;
  until: string;
}

/** sendRun's answer: the runner's, or a refusal before the POST (B-023) with its `failure` and fields. */
export interface SentRun extends Omit<RunResult, "failure"> {
  failure?: RunResult["failure"] | FlightRefusal["failure"];
  /** With `busy`: B-279's row `busy` with `inFlight`. */
  kind?: "inFlight";
  inFlight?: InFlight;
  next?: string;
  io?: IoDetail;
}

/** A refusal before anything of the run's script is sent (B-023): exit 2 `busy` or `io`, exit 3 `unresolved`. */
export type FlightRefusal =
  | { failure: "busy"; kind: "inFlight"; message: string; next: string; inFlight: InFlight }
  | { failure: "unresolved"; message: string; next: string }
  | { failure: "io"; message: string; next: string; io: IoDetail };

/** A run's place in flight (B-023): the lock and a write's marker, both held already, and its landing once the outcome is in. */
export interface Flight {
  /** The early line once the POST is sent: B-023's only POST hook (Am1: the lock and the marker never go through one). */
  hooks: PostHooks;
  /** The outcome is in (`ran`; undefined when the runner threw): the marker goes unless the outcome is unknown, then the lock. Never throws; returns warnings. */
  land(ran: Ran | undefined): string[];
}

/** What the flight reads of the run: its history id, whether it writes, and the CLI's stderr. */
export interface FlightRun {
  id: string;
  writeMode: boolean;
  stderr: PostContext["stderr"];
}

const { O_RDONLY, O_WRONLY, O_CREAT, O_EXCL, O_TRUNC } = nodeFs.constants;
const NOFOLLOW: number = nodeFs.constants.O_NOFOLLOW ?? 0;
const NONBLOCK: number = nodeFs.constants.O_NONBLOCK ?? 0;
/** The holder's record beside its lock (its history id) and an unresolved marker are this small. */
const MAX_RECORD_BYTES = 4096;
/** At most this many markers are read for one run; beyond it the run is refused (fail closed). */
const MAX_MARKERS = 256;
/** A busy holder's record is written right after its lock: waited for this many times 20 ms. */
const RECORD_TRIES = 10;
/** A folder that another run's landing removed under this one is made again this many times. */
const GONE_TRIES = 5;
const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INSTANCE_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/i;
const SHA256 = /^[0-9a-f]{64}$/;
/** Beside the lock (src/lock.ts): the claim of an epoch, its done mark, a holder renamed by a take-over. */
const LOCK_SIBLING = /^lock\.(?:e|r|s)([1-9][0-9]{0,14})(?:-[0-9a-f]{16})?$/;
const RECORD = "run.json";

const iso = (ms: number): string => new Date(ms).toISOString();
/** A time read from a lock or a marker file, in ms; undefined when it is none. Only this module's own ISO text of it is ever shown. */
const timeOf = (text: unknown): number | undefined => {
  const ms = typeof text === "string" ? Date.parse(text) : NaN;
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 - LOCK_GRACE_MS ? ms : undefined;
};
const codeOf = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? code : "UNKNOWN";
};
const errno = (code: string): Error => Object.assign(new Error(code), { code });
/** A path below the data folder as `/`-separated relative text, for messages and `io.path`. */
const relative = (home: string, file: string): string => path.relative(home, file).split(path.sep).join("/");

/** The SHA-256 of the script as given: the analyzer's scriptHash, and the in-flight key's second half. */
export function scriptHash(script: string): string {
  return createHash("sha256").update(script, "utf8").digest("hex");
}

/** `<data>/state/<instance-key>`: what B-023 keeps for one instance, whatever profile names it. */
function stateDir(home: string, profile: InstanceProfile): string {
  return path.join(home, "state", instanceKey(new URL(profile.baseUrl).host));
}

/**
 * The account of a marker: the SHA-256 of the profile's user name, never the name, though the
 * unkeyed hash confirms a guessed one (SECURITY.md). Trimmed and without case: an instance may sign
 * both spellings in as one user, whose marker must then refuse.
 */
function accountHash(profile: InstanceProfile): string {
  return createHash("sha256").update(profile.user.trim().normalize("NFKC").toLowerCase(), "utf8").digest("hex");
}

/** A small regular file read without following a link: undefined when absent, "bad" when it is no record. */
function readSmall(file: string): string | "bad" | undefined {
  let fd: number;
  try {
    fd = nodeFs.openSync(file, O_RDONLY | NOFOLLOW | NONBLOCK);
  } catch (error) {
    return codeOf(error) === "ENOENT" ? undefined : "bad";
  }
  try {
    const stat = nodeFs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink > 1 || stat.size > MAX_RECORD_BYTES) return "bad";
    const buffer = Buffer.alloc(MAX_RECORD_BYTES);
    const length = nodeFs.readSync(fd, buffer, 0, buffer.length, 0);
    return buffer.toString("utf8", 0, length);
  } catch {
    return "bad";
  } finally {
    nodeFs.closeSync(fd);
  }
}

function parseObject(text: string | "bad" | undefined): Record<string, unknown> | undefined {
  if (text === undefined || text === "bad") return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** The holder's record when it is this holder's (its epoch and start): its run id and profile, checked, so no text of the file reaches `next` unchecked. */
function holderRecord(dir: string, holder: LockInfo): { runId: string; instance: string } | undefined {
  const record = parseObject(readSmall(path.join(dir, RECORD)));
  if (!record || holder.epoch === undefined) return undefined;
  const { runId, instance, epoch, startedAt } = record;
  if (epoch !== holder.epoch || startedAt !== holder.startedAt) return undefined;
  return typeof runId === "string" && RUN_ID.test(runId) && typeof instance === "string" && INSTANCE_NAME.test(instance) ? { runId, instance } : undefined;
}

/** Writes the holder's record; best effort: without it a busy run names no run id. */
function writeRecord(dir: string, lock: Lock, run: FlightRun, instance: string): void {
  const body = `${JSON.stringify({ v: 1, runId: run.id, instance, epoch: lock.epoch, startedAt: lock.info.startedAt })}\n`;
  try {
    const fd = nodeFs.openSync(path.join(dir, RECORD), O_WRONLY | O_CREAT | O_TRUNC | NOFOLLOW, 0o600);
    try {
      nodeFs.writeSync(fd, body);
    } finally {
      nodeFs.closeSync(fd);
    }
  } catch {
    /* a busy run then names the run in flight by its times only */
  }
}

/** Removes the record if it is still this holder's; while the lock is held, nobody else writes it. */
function removeRecord(dir: string, lock: Lock): void {
  const record = parseObject(readSmall(path.join(dir, RECORD)));
  if (record?.epoch !== lock.epoch || record?.startedAt !== lock.info.startedAt) return;
  quietly(() => nodeFs.unlinkSync(path.join(dir, RECORD)));
}

function quietly(step: () => void): void {
  try {
    step();
  } catch {
    /* best effort */
  }
}

/** A folder made by another run's landing gone again: made again, a few times, before the error counts. */
function again<T>(step: () => T): T {
  for (let tries = 0; ; tries++) {
    try {
      return step();
    } catch (error) {
      const code = codeOf(error);
      if (tries >= GONE_TRIES || code !== "ENOENT") throw error;
    }
  }
}

/** Fsyncs a folder so a created, renamed or removed entry survives a crash; where the platform cannot, nothing. */
function syncDir(dir: string): void {
  let fd: number;
  try {
    fd = nodeFs.openSync(dir, O_RDONLY);
  } catch {
    return;
  }
  try {
    nodeFs.fsyncSync(fd);
  } catch (error) {
    if (!["EINVAL", "EPERM", "EISDIR", "EACCES", "ENOTSUP", "EBADF"].includes(codeOf(error))) throw error;
  } finally {
    nodeFs.closeSync(fd);
  }
}

/** The names in a folder, at most `cap` + 1 of them: undefined when it is absent. */
function namesIn(dir: string, cap: number): string[] | undefined {
  let handle: nodeFs.Dir;
  try {
    handle = nodeFs.opendirSync(dir);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return undefined;
    throw error;
  }
  const names: string[] = [];
  try {
    for (let entry = handle.readSync(); entry && names.length <= cap; entry = handle.readSync()) names.push(entry.name);
  } finally {
    handle.closeSync();
  }
  return names;
}

/**
 * What refuses the script (B-023): its marker, or a marker or a markers folder that cannot be
 * checked (`unchecked`: what, and `fix`: what the user does about it, for the message), which may
 * guard it: fail closed.
 */
type Guard = { runId: string; at?: string } | { unchecked: string; fix: string; runId?: string };

/** The first unresolved marker of this instance that `guards` picks, or that cannot be checked, if any (B-023). Throws on a folder it cannot read. */
function unresolvedFor(dir: string, guards: (marker: Record<string, unknown>) => boolean, home: string): Guard | undefined {
  const names = namesIn(dir, MAX_MARKERS);
  if (!names) return undefined;
  if (names.length > MAX_MARKERS) {
    return {
      unchecked: `the folder ${relative(home, dir)}, which holds more than ${MAX_MARKERS} entries,`,
      fix:
        "The user removes from it what is not a marker (a marker is named by its run id), or settles markers as ai-4-snow history --help says, " +
        `until it holds ${MAX_MARKERS} entries or fewer.`,
    };
  }
  for (const name of names.filter((entry) => RUN_ID.test(entry))) {
    const text = readSmall(path.join(dir, name));
    if (text === undefined) continue; // settled meanwhile
    const marker = parseObject(text);
    const hashed = (value: unknown): boolean => typeof value === "string" && SHA256.test(value);
    // A marker written before FIX-172 names no account.
    if (!marker || marker.v !== 1 || marker.runId !== name || !hashed(marker.scriptHash) || !(marker.account === undefined || hashed(marker.account))) {
      return {
        unchecked: `the marker ${relative(home, path.join(dir, name))}`,
        fix:
          "The user checks on the instance, with a read-only script, whether the write it may guard applied, then the user removes it; " +
          "or the user makes it a readable marker again.",
        runId: name,
      };
    }
    const at = timeOf(marker.at);
    if (guards(marker)) return { runId: name, ...(at !== undefined ? { at: iso(at) } : {}) };
  }
  return undefined;
}

/**
 * Writes the marker durably: a temp file (0600, fsynced), renamed to `<runId>`, the folder fsynced.
 * Throws a local error, and then leaves no marker: the run it guards is refused before its sign-in.
 */
function writeMarker(dir: string, runId: string, body: string): void {
  const temp = path.join(dir, `.${runId}.${randomBytes(8).toString("hex")}.tmp`);
  const file = path.join(dir, runId);
  let created = false;
  let renamed = false;
  try {
    const fd = again(() => {
      nodeFs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      return nodeFs.openSync(temp, O_WRONLY | O_CREAT | O_EXCL | NOFOLLOW, 0o600);
    });
    created = true;
    try {
      const bytes = Buffer.from(body, "utf8");
      for (let offset = 0; offset < bytes.length;) {
        const written = nodeFs.writeSync(fd, bytes, offset, bytes.length - offset);
        if (!(written > 0)) throw errno("EIO");
        offset += written;
      }
      nodeFs.fsyncSync(fd);
    } finally {
      nodeFs.closeSync(fd);
    }
    // Windows refuses a rename while another process (antivirus, an indexer) holds the file: retried as lock.ts does.
    retryFs(() => nodeFs.renameSync(temp, file));
    created = false;
    renamed = true;
    syncDir(dir);
  } catch (error) {
    if (created) quietly(() => nodeFs.unlinkSync(temp));
    if (renamed) quietly(() => nodeFs.unlinkSync(file));
    throw error;
  }
}

/** Removes what this holder's lock left beside it (the claims, marks and taken-over files of its epoch and older) and the folders it emptied. */
function clearAfter(lockDir: string, epoch: number, home: string): void {
  // Claims (`e`) go before marks (`r`): a mark without its claim is passed over, while a claim
  // without its mark would read as a claimant still at work.
  for (const name of (namesIn(lockDir, 64) ?? []).sort()) {
    const match = LOCK_SIBLING.exec(name);
    if (match && Number(match[1]) <= epoch) quietly(() => nodeFs.unlinkSync(path.join(lockDir, name)));
  }
  removeEmpty(lockDir, home, 3);
}

/** Removes `dir` and then up to `levels - 1` folders above it while they are empty; never the data folder. */
function removeEmpty(dir: string, home: string, levels: number): void {
  for (
    let current = dir, left = levels;
    left > 0 && relative(home, current) && !relative(home, current).startsWith("..");
    current = path.dirname(current), left--
  ) {
    try {
      nodeFs.rmdirSync(current);
    } catch {
      return;
    }
  }
}

/** An I/O failure as `io`: its errno and the path below the data folder (never an absolute path). */
function ioOf(error: unknown, home: string, file: string): IoDetail {
  const given = (error as { path?: unknown } | null)?.path;
  const named = (error as { name?: unknown } | null)?.name === "LocalIoError" && typeof given === "string" ? given : relative(home, file);
  return { code: codeOf(error), path: named };
}

/**
 * B-023: takes the run's in-flight lock (B-022) for its instance key and script hash, before its
 * sign-in, reads the unresolved markers of that instance, and writes a write run's own marker. Its
 * TTL is `timeoutMs` plus 60 s; a holder is stale only past it, never because its process is gone,
 * since its POST may still run on the instance. Refused, nothing is sent: the same script in flight
 * is `busy` (exit 2, with `inFlight`), a write of it whose outcome is unknown is `unresolved` (exit
 * 3), and a lock, a markers folder or a marker that cannot be used is `io` (exit 2). Otherwise the
 * flight holds the lock, and the marker, until land(). All of it before any request and never
 * through a POST hook (Am1, the planner's triage, approved): a refusal keeps its own failure with
 * zero requests, and the marker is on disk before the sign-in, so no POST goes without it.
 */
export async function inFlight(
  ctx: { home: string; deps: { now: () => number } },
  profile: InstanceProfile,
  hash: string,
  timeoutMs: number,
  run: FlightRun,
): Promise<Flight | { refused: FlightRefusal }> {
  const { home } = ctx;
  const state = stateDir(home, profile);
  const lockDir = path.join(state, "inflight", hash);
  const lockFile = path.join(lockDir, "lock");
  const markers = path.join(state, "unresolved");
  const ofScript = (marker: Record<string, unknown>): boolean => marker.scriptHash === hash;
  const refuseUnresolved = (guard: Guard): FlightRefusal =>
    unresolved(profile, guard, guard.runId ? relative(home, path.join(markers, guard.runId)) : undefined);
  // Markers that cannot be read: io, whose next never names another data folder, since this one's markers guard writes
  // whose outcome is unknown; with the lock held or not.
  const markersIo = (error: unknown): FlightRefusal => {
    const where = relative(home, markers);
    return {
      failure: "io",
      io: ioOf(error, home, markers),
      message:
        `Not sent: the unresolved-write markers of this instance could not be read (${codeOf(error)}: ${where} in the data folder), ` +
        "so nothing proves that no write of this script is still running.",
      next: ioNext(codeOf(error), where, "read"),
    };
  };
  let lock: Lock | undefined;
  for (let waited = 0; !lock;) {
    try {
      lock = again(() => acquireLock(lockFile, { ttlMs: timeoutMs + LOCK_GRACE_MS, root: home, now: ctx.deps.now, isAlive: () => true }));
    } catch (error) {
      if (!(error instanceof LockBusyError)) {
        // Refusing needs no lock: a marker of this script, or one that cannot be checked, still refuses it as unresolved, and
        // markers that cannot be read refuse it with their own io, so the lock's io, whose next may lead to another data
        // folder, never stands in for a write whose outcome is unknown.
        let guard: Guard | undefined;
        try {
          guard = unresolvedFor(markers, ofScript, home);
        } catch (unread) {
          return { refused: markersIo(unread) };
        }
        return { refused: guard ? refuseUnresolved(guard) : lockIo(error, home, lockFile) };
      }
      const record = holderRecord(lockDir, error.holder);
      if (record || ++waited > RECORD_TRIES) return { refused: busy(profile, error.holder, record, ctx.deps.now()) };
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  const held = lock;
  writeRecord(lockDir, held, run, profile.name);
  let guard: Guard | undefined;
  try {
    guard = unresolvedFor(markers, ofScript, home);
  } catch (error) {
    release(held, lockDir, home);
    return { refused: markersIo(error) };
  }
  if (guard) {
    release(held, lockDir, home);
    return { refused: refuseUnresolved(guard) };
  }
  const marker = path.join(markers, run.id);
  if (run.writeMode) {
    try {
      const body = { v: 1, runId: run.id, scriptHash: hash, instance: profile.name, account: accountHash(profile), at: iso(ctx.deps.now()) };
      writeMarker(markers, run.id, `${JSON.stringify(body)}\n`);
    } catch (error) {
      release(held, lockDir, home);
      return {
        refused: {
          failure: "io",
          io: ioOf(error, home, marker),
          message:
            `Not sent: the unresolved-write marker could not be written before the sign-in (${codeOf(error)}: ${relative(home, marker)} in the data folder), ` +
            `and no write goes to "${profile.name}" without it.`,
          next: ioNext(codeOf(error), relative(home, markers), "write"),
        },
      };
    }
  }
  // One early line per run, at its script's POST: B-028's follow-up is a second POST of the same session, which prints none.
  let told = false;
  return {
    hooks: {
      onPostSent: (post: PostInfo) => {
        if (told) return;
        told = true;
        tell(run.stderr, sentLine("run", run.id, post.at, timeoutMs));
      },
    },
    land: (ran) => {
      const warnings: string[] = [];
      if (held.tookOver) {
        // The stale lock's time as a time this module formats, or nothing: a lock file's text never reaches the output.
        const started = timeOf(held.tookOver.startedAt);
        warnings.push(
          `took over the in-flight lock of this script from a run${started !== undefined ? ` started ${iso(started)}` : ""}, ` +
            "which held it past its TTL (it was killed or stalled): that run's outcome is unknown",
        );
      }
      // The marker goes with a final outcome, while the lock still keeps the same script out: `ran` yes, or no, which
      // a run that ended before its POST was handed over has (a refused sign-in, a form without its token, a transport
      // error, an interrupt; a started line that could not be written, B-024), as nothing of it was sent. An unknown
      // outcome keeps it, and so does a runner that threw.
      if (run.writeMode && (ran === "yes" || ran === "no")) {
        try {
          // Retried on Windows as the rename is: a transient EPERM must not keep the marker of a known outcome.
          retryFs(() => nodeFs.unlinkSync(marker));
          quietly(() => syncDir(markers));
          removeEmpty(markers, home, 2);
        } catch (error) {
          if (codeOf(error) !== "ENOENT") {
            warnings.push(
              `the unresolved-write marker of this run could not be removed (${codeOf(error)}: ${relative(home, marker)} in the data folder): ` +
                "the same script stays refused on this instance until the user removes it",
            );
          }
        }
      }
      release(held, lockDir, home);
      return warnings;
    },
  };
}

/**
 * Whether the markers folder is there: "absent" only when it, or a folder above it up to the data
 * folder, does not exist; else "there", or the folder at fault with its code. At fault is a link in
 * the markers folder's place, a link above it that leads nowhere, or what is no folder: opening it
 * would read another folder's markers, or read as none. A link above it that leads to a folder is
 * the user's choice, as for src/fs/'s mkdirPrivate.
 */
function markersFolder(home: string, state: string, markers: string): "absent" | "there" | { at: string; code: string } {
  let above = home;
  for (const dir of [home, path.dirname(state), state, markers]) {
    let info: nodeFs.Stats;
    try {
      info = nodeFs.lstatSync(dir);
    } catch (error) {
      // What refuses a look at a name is the folder that holds it.
      return codeOf(error) === "ENOENT" ? "absent" : { at: above, code: codeOf(error) };
    }
    if (info.isSymbolicLink()) {
      if (dir === markers) return { at: dir, code: "ELOOP" };
      try {
        info = nodeFs.statSync(dir);
      } catch (error) {
        return { at: dir, code: codeOf(error) === "ENOENT" ? "ELOOP" : codeOf(error) };
      }
    }
    if (!info.isDirectory()) return { at: dir, code: "ENOTDIR" };
    above = dir;
  }
  return "there";
}

/**
 * FIX-172 (B-023's step 4): what refuses a story write on the profile's instance and account, before
 * any request of it: any unresolved-write marker there, whatever script it guards (exit 3
 * `unresolved`). A marker of another account passes only when it names that account, so one written
 * before FIX-172 refuses; a marker or a markers folder that cannot be read refuses as `unresolved`
 * too, never as `io`. It reads the markers of the profile's host only: another host name of the
 * same instance has its own folder, a known gap until B-922 (its item 6). It takes no lock, sends
 * nothing and removes no marker. Only writes call it: before `history resolve` (B-921), it would
 * refuse the read that settles a marker.
 */
export function storyUnresolved(home: string, profile: InstanceProfile): Extract<FlightRefusal, { failure: "unresolved" }> | undefined {
  const state = stateDir(home, profile);
  const markers = path.join(state, "unresolved");
  const account = accountHash(profile);
  const unread = (at: string, code: string): Guard => ({
    unchecked:
      at === markers
        ? `the markers folder ${relative(home, markers)} (${code})`
        : `the ${relative(home, at) ? `folder ${relative(home, at)}` : "top folder"} (${code}), above the markers folder,`,
    fix: "The user makes that path a folder ai-4-snow can read, with the markers it held still in it: an empty folder in its place would hide them.",
  });
  const folder = markersFolder(home, state, markers);
  if (folder === "absent") return undefined;
  let guard: Guard | undefined;
  if (folder === "there") {
    try {
      guard = unresolvedFor(markers, (marker) => marker.account === undefined || marker.account === account, home);
    } catch (error) {
      guard = unread(markers, codeOf(error));
    }
  } else {
    guard = unread(folder.at, folder.code);
  }
  return guard && unresolved(profile, guard, guard.runId ? relative(home, path.join(markers, guard.runId)) : undefined, true);
}

/** Gives the lock up, with its record before it and the files it left after it. Never throws. */
function release(lock: Lock, lockDir: string, home: string): void {
  quietly(() => removeRecord(lockDir, lock));
  lock.release();
  quietly(() => clearAfter(lockDir, lock.epoch, home));
}

function lockIo(error: unknown, home: string, file: string): FlightRefusal {
  const io = ioOf(error, home, file);
  return {
    failure: "io",
    io,
    message:
      `Not sent: the in-flight lock of this script could not be taken (${io.code ?? "error"}: ${io.path} in the data folder), ` +
      "so nothing proves that the same script is not running already.",
    next: ioNext(io.code, io.path, "write"),
  };
}

/** The codes of a folder that permissions or a read-only mount keep from ai-4-snow: the path itself is sound. */
const DENIED = new Set(["EACCES", "EPERM", "EROFS"]);

/**
 * The `next` of a path in the data folder that a run could not use (B-023), for the user, never the
 * agent. A write that permissions or a read-only mount refuse: the user makes the folder writable,
 * or sets AI4SNOW_DATA, which src/paths.ts honours on every platform before any other setting, to
 * a writable folder outside the project, but only once each unresolved-write marker of this folder
 * is settled, since a new folder holds none of them. A refused read asks for it to be readable;
 * any other code (ENOTDIR, ELOOP, EISDIR, EMLINK, ENOSPC, …) names the path to fix. Neither of
 * those two names another folder.
 */
function ioNext(code: string | undefined, where: string, use: "read" | "write"): string {
  if (!DENIED.has(code ?? "")) {
    return `Tell the user that ai-4-snow cannot use ${where} in its data folder (${code ?? "error"}): they fix that path, then run the script again.`;
  }
  if (use === "read") return `Tell the user that ai-4-snow cannot read ${where} in its data folder; they make it readable, then run the script again.`;
  return (
    `Tell the user that ai-4-snow cannot write its data folder here (${where} in it): they make that folder writable, then run the script again. ` +
    "Or they set AI4SNOW_DATA to the absolute path of a writable folder outside the project, but only once each unresolved-write marker " +
    "of this folder (state/<instance-key>/unresolved/ in it) is settled, as ai-4-snow history --help says: a new folder holds none of them."
  );
}

/** The `busy` refusal; its times are the lock file's, read as times (a claim in progress has no end: its 60 s). */
function busy(profile: InstanceProfile, holder: LockInfo, record: { runId: string; instance: string } | undefined, now: number): FlightRefusal {
  const started = timeOf(holder.startedAt) ?? now;
  const since = iso(started);
  const until = iso(timeOf(holder.expiresAt) ?? started + LOCK_GRACE_MS);
  const named = record ? `run ${record.runId}` : "another run";
  return {
    failure: "busy",
    kind: "inFlight",
    inFlight: { ...(record ? { runId: record.runId } : {}), since, until },
    message: `Not sent: ${named} of this script on the instance of "${profile.name}" is in flight since ${since}; the script did not run`,
    next: record
      ? `Do not start this script again: wait for the output of run ${record.runId}, which is still running (its lock lapses at ${until} at the latest), ` +
        `or read "ai-4-snow history show ${record.runId} -i ${record.instance}" once it has ended.`
      : `Do not start this script again: wait for the run in flight to end (its lock lapses at ${until} at the latest), ` +
        `then read its entry with "ai-4-snow history list -i ${profile.name}".`,
  };
}

/**
 * The `unresolved` refusal. The marker never expires: until B-921's `history resolve` settles the
 * outcome, the user removes it by hand, after checking on the instance whether the write applied.
 * `message`, which the user reads on stderr too, names the user in each step, in that order, with
 * the marker's path below the data folder; `next` tells the agent to stop and tell the user, in the
 * same order, and names `history resolve <runId>` only as not available yet, as B-233's write-mode
 * `next` does. For a story write (`story`, FIX-172) the marker may guard any script, that of a run
 * still in flight included, whose own end removes it.
 */
function unresolved(profile: InstanceProfile, guard: Guard, file: string | undefined, story = false): Extract<FlightRefusal, { failure: "unresolved" }> {
  const where = "in ai-4-snow's data folder (the folder that ai-4-snow --help names)";
  if ("unchecked" in guard) {
    return {
      failure: "unresolved",
      message:
        `Not sent: ${guard.unchecked} ${where} cannot be checked for an unresolved write on the instance of "${profile.name}", so one may ` +
        `${story ? "still be running there; the story write did not run" : "guard this script; the script did not run"}. ${guard.fix}`,
      next:
        `Stop and tell the user: do not ${story ? "start a story write on this instance" : "run this script"}. Its message names what cannot be checked and how the user settles it` +
        `${guard.runId ? ` until history resolve ${guard.runId} exists (B-921)` : ""}; never remove anything there yourself.`,
    };
  }
  return {
    failure: "unresolved",
    message:
      `Not sent: run ${guard.runId}${guard.at ? ` (started ${guard.at})` : ""}, a write ${story ? "" : "of this script "}on the instance of "${profile.name}", ` +
      `has an unknown outcome, and its transaction may still be running; the ${story ? "story write" : "script"} did not run. ` +
      (story ? "If that run is still in flight, wait for it: its own final outcome removes the marker. Otherwise, until" : "Until") +
      ` history resolve exists (B-921), the user settles it: the user checks on the instance, with a read-only script, whether that write ` +
      `applied, then the user removes the marker ${file ?? guard.runId} ${where}.`,
    next:
      `Stop and tell the user: do not ${story ? "start a story write on this instance" : "run this script again"}. Its message says how the user settles run ${guard.runId} until ` +
      `history resolve ${guard.runId} exists (B-921): first the user checks the write on the instance with a read-only script, ` +
      "then the user, never you, removes the marker it names.",
  };
}

/**
 * The clock of the run's flight and POST hooks: the CLI's, or the system's when it throws (only a
 * test's can; bin.ts wires none), so a failing clock never turns into a refusal or an outcome.
 */
function steady(clock: () => number): () => number {
  return () => {
    try {
      return clock();
    } catch {
      return Date.now();
    }
  };
}

/** A run refused before its sign-in, as the runner's answer reads: nothing sent, `ran: "no"`. */
function refusedRun(profile: InstanceProfile, refused: FlightRefusal | (AheadRefusal & { failure: "io" })): SentRun {
  const { failure, message } = refused;
  return {
    ok: false,
    failure,
    ran: "no",
    message,
    logs: [],
    instance: profile.name,
    durationMs: 0,
    ...("next" in refused ? { next: refused.next } : {}),
    ...("inFlight" in refused ? { kind: refused.kind, inFlight: refused.inFlight } : {}),
    ...("io" in refused ? { io: refused.io } : {}),
  };
}

/**
 * The run handler's POST: runner.ts's runScript, within the run's flight (B-023): refused before
 * the sign-in while the same script is in flight or unresolved on the instance, or when its lock or
 * its marker cannot be written, else with a write's marker on disk before the sign-in and the early
 * line once the POST is sent. The lock goes once the outcome is in, on every outcome; the marker
 * only with a final one. Between the flight and the sign-in goes the run's `started` line (B-024,
 * `post.ahead`, required): one that must exist first and cannot be written refuses the run with
 * `io`, and the flight lands as `ran: "no"`. A nonce runScript would refuse (B-020) is refused
 * before the flight, so nothing is held or written for it.
 */
export async function sendRun(profile: InstanceProfile, script: string, options: RunOptions, post: RunPostContext): Promise<SentRun> {
  const { home } = options;
  // The run handler always passes the data folder (its auth backoff's); without it there is no lock to hold.
  if (!home) throw new Error("sendRun needs the data folder: the in-flight lock lives there (B-023)");
  // B-024, fail closed: the type requires the write-ahead, and a caller the type does not reach gets no run without it,
  // a write's above all, which may go only once its started line is on disk. Thrown before the flight: nothing is held.
  if (typeof post.ahead !== "function") throw new Error("sendRun needs the run's write-ahead (B-024): without it no started line goes first; nothing was sent");
  // B-020: a nonce runScript would refuse before the sign-in is refused here, before the flight, with runScript's own
  // refusal: nothing is sent, and no lock, marker or started line is left for it.
  const problem = nonceProblem(options.nonce);
  if (problem !== undefined) {
    return {
      ok: false,
      failure: "transport",
      ran: "no",
      message: `refused before the sign-in: ${problem}; ${NOT_RUN}`,
      logs: [],
      instance: profile.name,
      durationMs: 0,
    };
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = steady(options.now ?? Date.now);
  const flight = await inFlight({ home, deps: { now } }, profile, scriptHash(script), timeoutMs, post);
  if ("refused" in flight) return refusedRun(profile, flight.refused);
  // B-024: the started line, once the flight is held and before the sign-in. Refused, or thrown, nothing was sent: the
  // flight lands as ran "no", so a write's marker goes with the lock and never refuses the script as unresolved.
  let ahead: AheadRefusal | undefined;
  try {
    ahead = post.ahead();
  } catch (error) {
    flight.land("no");
    throw error;
  }
  if (ahead) {
    const landed = flight.land("no");
    const refused = refusedRun(profile, { failure: "io", ...ahead });
    return landed.length ? { ...refused, warnings: landed } : refused;
  }
  let result: RunResult | undefined;
  let warnings: string[] = [];
  try {
    result = await runScript(profile, script, { ...options, now, postHooks: flight.hooks });
  } finally {
    warnings = flight.land(result?.ran);
  }
  return warnings.length ? { ...result, warnings: [...(result.warnings ?? []), ...warnings] } : result;
}

/**
 * probe's sign-in, and its one POST with `script` (`probe --capabilities`): runner.ts's probe, with
 * the options as they are given. `probe`, `probe --capabilities` and `doctor --online` reach it.
 * B-023 (Am1, the planner's triage, approved): each prints the early line once, with its own
 * command and id. A posted script (`--capabilities`) gets it from the runner's onPostSent, as
 * `run`'s does, once that POST is handed over; a plain `probe` and `doctor --online`, whose only
 * POST is the sign-in, once the sign-in is handed to the transport.
 */
export function sendProbe(profile: InstanceProfile, options: SessionOptions & ProbeScript, post: PostContext): Promise<ProbeResult & { exec?: ExecResult }> {
  const now = steady(options.now ?? Date.now);
  const say = (at: number): void => tell(post.stderr, sentLine(post.command, post.id, at, options.timeoutMs ?? PROBE_TIMEOUT_MS));
  if (options.script !== undefined) return probe(profile, { ...options, now, postHooks: { onPostSent: (sent: PostInfo) => say(sent.at) } });
  const inner: FetchLike = options.fetchImpl ?? fetch;
  let told = false;
  const fetchImpl: FetchLike = (input, init) => {
    const sending = inner(input, init);
    if (!told && init?.method === "POST") {
      told = true;
      try {
        say(now());
      } catch {
        /* the early line only reports: the sign-in goes on */
      }
    }
    return sending;
  };
  return probe(profile, { ...options, fetchImpl });
}

/**
 * The hooks around every script POST of a `discover`, the info script's and each page's (FIX-079).
 * None until an item fills them here; the early line is discover's own (src/knowledge/discover.ts).
 */
export function discoverHooks(_post: PostContext): PostHooks | undefined {
  return undefined;
}
