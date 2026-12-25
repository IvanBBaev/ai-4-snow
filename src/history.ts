// Local journal of runs, one JSON line per event in <data>/history/<instance>.jsonl (0600, folder
// 0700). Write-ahead: a `started` line before anything is sent, a `finished` line after; a
// started run without a finished line reads as ran "unknown" (the CLI died in between).
// Refusals are `blocked` lines. Result values are never kept (B-252): only the result's shape by
// type (every object a map, without its key names), its size and an HMAC under the instance key's
// history key, `<keyId>:<hex>` (B-025, src/keys.ts). Credentials are never written. The history is a journal that keeps every entry until
// a person changes or purges it (`history purge`): nothing expires by age or size (OD-15).
//
// Lines written before B-252 are scrubbed: every history read or write first sweeps the files of
// the history folder (and of the old layout's, until one sweep of it completes) and rewrites
// each one not scrubbed yet under its own lock, without result values, plain result hashes and
// key names, behind a `scrubbed` marker line that names the scrub's version. Files are streamed
// in chunks, never read whole; a rewrite is flushed to disk before it replaces the file. Readers
// scrub every old line they return.
//
// Scrub version 3 (FIX-057; version 2 is B-239's, which drops the plain hashes of v2 lines) rewrites
// once more each file whose marker names an older version, with both rules in one pass: no part
// of a line is kept as it was unless it is JSON and scrubbed. A part that is not JSON, or
// is over the size limit, becomes what readers show of it (B-252's placeholder, or an oversized
// line's leading plain members), and one readers show nothing of becomes a `dropped` line that
// keeps only its size, and its time and id in the form this CLI writes them. Readers skip it as
// they skip the marker. The sweep and the purge also remove the temporary files that rewrites cut
// short by a crash left behind, under their journals' locks.
//
// What is kept of a JSON part (FIX-186): the members its kind has, as some version of this CLI writes
// them, written as JSON.stringify writes the value, so a member given twice or one no kind has (an
// own `__proto__`) is not kept; a line of no kind this CLI writes (an unknown `v`, a value that is no
// object) is dropped, and readers show nothing of it. Text nested deeper than the cut follows is
// never parsed.
//
// The marker says which scrub rewrote a file, not what came after it: an older CLI on the same data
// folder appends lines as it writes them. So the sweep also reads the lines added since a file was last
// found clean, each once, and scrubs the file again when it would change one (FIX-131). How far a
// file is known clean stays in this process and in a note beside the file (src/history-clean.ts).
//
// Glued lines (FIX-022): an append starts with a newline when the file does not end in one (an
// editor saved it without, or an append was cut short). A line that is not JSON, such as one an
// older version glued, is cut only where the JSON grammar shows that another line begins, and
// readers, the scrub and the purge judge each piece on its own.
//
// Durable appends (B-024): every append (started, finished, blocked) takes the file's lock for
// the append alone, so a scrub or a `history purge --before` that rewrites the file under that
// lock keeps it, and it returns only once the line is flushed to disk (fsync; on creation its
// folder too, where the platform allows). A write-mode run sends nothing until that returns.
//
// Generated scripts (B-038, OD-56 I4-Q23): the lines of a script the CLI generates itself (a story's
// preview, apply and CHECK, `history resolve`'s read, once they are built) are to be built by
// `generatedLine` and `generatedFinishedLine`. The started line keeps the generator's name and
// version, the story and the step, and HMACs of the script's body (a fixed text that reads
// A4S.params) and of its canonical input (the POST's parameters) under the instance key's history
// key, never the body or a value of the input; the finished line keeps the outcome's codes, never a
// message. `regenerate` builds the body again from the input, which the POST needs, where the
// story keeps it (not on `confidential`, where nothing can be regenerated, by design).
// The agent's own scripts (`run`) keep their text, masked (B-276), and carry no `generated`.

import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  type BigIntStats,
  unlinkSync,
  writeFileSync,
  writeSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { canon, signedText } from "./canon.js";
import { dataHome } from "./config.js";
import { ConfigError } from "./errors.js";
import { cleanUpTo, readCleanNote, removeCleanNote, signatureOf, tailDigest, writeCleanNote, type CleanNote } from "./history-clean.js";
import { maskStored, shownText } from "./history-view.js";
import { INSTALL_KEY_FILE, keyedFingerprint, type DerivedKey } from "./keys.js";
import { MASK_VERSION, maskScript } from "./mask/index.js";
import type { DataClass, EnvironmentRole } from "./policy.js";
import type { CancelState, FailureKind, Ran } from "./runner.js";
import { escapeHiddenInJson } from "./untrusted.js";
import {
  acquireLock,
  LOCK_GRACE_MS,
  LockBusyError,
  LockLostError,
  namedHolder,
  removeTemp,
  retryFs,
  type Lock,
  type LockInfo,
  type LockOptions,
} from "./lock.js";

/** The version of every line this CLI appends (B-239: keyed fingerprints only). Readers take v2 lines too. */
export const HISTORY_VERSION = 3;
/** The line versions readers take: v2 (B-211 to B-025), v3 (B-239). */
export type LineVersion = 2 | 3;

/** A line version readers take. */
export function isLineVersion(value: unknown): value is LineVersion {
  return value === 2 || value === HISTORY_VERSION;
}

/** `story`: a script the CLI generated for a story's step (B-038), whose line `generatedLine` builds. */
export type HistoryCommand = "run" | "discover" | "probe" | "doctor" | "story";

/** B-038: the generator of a script the CLI wrote itself: a registered name and its version. */
export interface GeneratedBy {
  name: string;
  version: number;
}

/** B-038: the story and the step a generated script was posted for. */
export interface StoryStep {
  id: string;
  step: string;
}

/** One `--file` as the journal keeps it (B-239): its name, its length and an HMAC of its bytes, never its text or a plain hash. */
export interface JournalFile {
  name: string;
  bytes: number;
  /** `<keyId>:<hex>` under the instance key's history key; absent without a key. */
  hmac?: string;
}

/** FIX-170: what a write's `started` line keeps of its POST's text: 64 hex digits. */
export interface PostedText {
  sha256: string;
}

export interface StartedEntry {
  v: LineVersion;
  kind: "started";
  id: string;
  at: string;
  command: HistoryCommand;
  instance: string;
  host: string;
  user: string;
  cliVersion: string;
  /** B-271: the class and role in force when the command started; absent on a line written before them. */
  dataClass?: DataClass;
  role?: EnvironmentRole;
  /** B-230: the id of the profile's valid authorisation record, null without one; only where the class in force is `confidential`. */
  authId?: string | null;
  flags: Record<string, unknown>;
  /** Filled by B-215 (`--reason`, `--ticket`). */
  reason: string | null;
  ticket: string | null;
  /** B-227: the profile's SN_TICKET_WAIVER, when it stood in for the ticket on a protected instance. */
  ticketWaiver?: string;
  /**
   * B-239: `<keyId>:<hex>`, an HMAC of B-017's input record (the text its `inputHash` is the SHA-256
   * of) under the instance key's history key. A v2 line held the plain `inputHash`, which the sweep drops.
   */
  inputHmac?: string;
  /** B-020: the tag of the nonce a run's or a probe's POST is wrapped with, which its trailer carries as `n=`; never the nonce. */
  nonceTag?: string;
  /**
   * FIX-170: the SHA-256 of the whole text a write's POST carries, so a reader of execution history tells a row with
   * this run's tag whose text differs. Plain, as the text holds the run's random nonce, which no line keeps.
   */
  posted?: PostedText;
  /**
   * B-239: `<keyId>:<hex>`, an HMAC of the script as sent under the instance key's history key; absent
   * without a key. A v2 line held a plain `scriptSha256`: the sweep replaces it from the stored script.
   */
  scriptHmac?: string;
  /** The script with its secrets masked (B-276); `scriptMasked` says so, and `scriptHmac` is of the script as sent. Never on a generated line. */
  script?: string;
  scriptMasked?: true;
  /** FIX-119: the version of the masking (src/mask/text.ts) that masked `script`; a line written before it has none, and readers then judge the script anew. */
  maskVersion?: number;
  /**
   * B-038: the generator of a script the CLI generated (`generatedLine`), whose text the line never
   * keeps; `scriptHmac` is of the generated text and `inputHmac` of its canonical input.
   */
  generated?: GeneratedBy;
  /** B-038: the story and the step of a generated script. */
  story?: StoryStep;
}

export interface Outcome {
  ok: boolean;
  failure?: string;
  ran?: string;
  cancel?: string;
  message?: string;
}

/** What a finished line keeps of a result: never its value (B-252). */
export interface ResultRecord {
  returned: boolean;
  /** B-239: the masking version (src/mask/text.ts) of the result `hmac` fingerprints; with `hmac` only. */
  maskVersion?: number;
  /** historyShape: types only; every object is a map, without its key names. */
  shape?: unknown;
  bytes?: number;
  /**
   * `<keyId>:<hex>`: HMAC-SHA256 of the masked result's canonical JSON (object keys sorted) under the
   * instance key's history key (B-025, B-239);
   * absent without a key. A line written before B-025 holds a bare hex HMAC under a key per
   * profile, which compares `unknown` with every other (compareFingerprints).
   */
  hmac?: string;
}

export interface FinishedEntry {
  v: LineVersion;
  kind: "finished";
  id: string;
  at: string;
  outcome: Outcome;
  result?: ResultRecord;
  durationMs?: number;
  /** The instance's own sys_script_execution_history record. */
  historyId?: string;
  /** B-028: the run's sys_rollback_context, from its history row (OD-42). */
  rollbackContext?: string;
  /** B-028: whether the run can be rolled back by its history id: "run", "none", or "unknown" when the row could not be read. */
  reversible?: "run" | "none" | "unknown";
  /** B-028: the instant the rollback context expires, or "unknown"; `rollbackUntilSource` says where the retention came from. */
  rollbackUntil?: string;
  rollbackUntilSource?: "property" | "family-default";
  /** B-028: the instant the execution history row expires, or "unknown". */
  historyExpires?: string;
  historyExpiresSource?: "property" | "family-default";
  /**
   * B-350: the instance's time at the run's start (`t0`, first act of the wrapper's `before()`) and end (`t1`, its meta
   * marker), UTC `YYYY-MM-DD HH:MM:SS`; a time the wrapper could not read is absent. Never the skew.
   */
  instanceTime?: { t0?: string; t1?: string };
  /**
   * FIX-161: the run's identity check failed (`stale=identity`): the instance key's stores belong to another instance. The
   * run's started-line fingerprints then read `unknown` (`unknownFingerprints`). `instanceId` is the one the run reported,
   * when it reported one that is an id.
   */
  staleIdentity?: { instanceId?: string };
}

/**
 * Every field of a `finished` line, with who reads it. A field the CLI writes and no consumer is
 * named for does not belong on the line: the journal test fails on a field missing here. Of a
 * `started` line it names `posted.sha256` alone (FIX-170).
 */
export const JOURNAL_FIELDS: Readonly<Record<keyof FinishedEntry | "posted.sha256", readonly string[]>> = {
  v: ["history show", "history list"],
  kind: ["history show", "history list"],
  id: ["history show", "history list"],
  at: ["history show", "history list"],
  outcome: ["history show", "history list"],
  result: ["history show"],
  durationMs: ["history show", "history list"],
  historyId: ["history show", "B-955", "B-941", "B-298"],
  rollbackContext: ["B-955", "B-941", "B-298"],
  reversible: ["B-955", "B-941"],
  rollbackUntil: ["B-955", "B-941", "B-298"],
  rollbackUntilSource: ["B-955", "B-298"],
  historyExpires: ["B-298"],
  historyExpiresSource: ["B-298"],
  instanceTime: ["history show", "B-921", "B-918", "B-907", "B-320"],
  staleIdentity: ["history show", "B-964"],
  "posted.sha256": ["B-918", "B-921"],
};

export interface BlockedEntry {
  v: LineVersion;
  kind: "blocked";
  id: string;
  at: string;
  command: HistoryCommand;
  instance: string;
  decision: "blocked";
  failure: string;
  message: string;
  flags: Record<string, unknown>;
  /** Analyzer refusals (B-210): an HMAC of the script as sent, `<keyId>:<hex>` (B-239); absent without a key. */
  scriptHmac?: string;
  analysis?: {
    engine: string;
    decision: string;
    findings: { rule: string; action: string; line: number }[];
    suppressions?: { rule: string; line: number; reason: string }[];
    /** Blocked attempts at this script within 15 minutes (B-212). */
    attempt?: number;
  };
}

/**
 * B-271: the data class changed. A raise (`why`: the profile declares more, a suspected clone, the production flag)
 * counts what it removed per store; a person's `class --lower` has `why: ["confirmed"]` and no stores.
 */
export interface ClassEntry {
  v: LineVersion;
  kind: "class";
  id: string;
  at: string;
  instance: string;
  from: DataClass;
  to: DataClass;
  role: EnvironmentRole;
  why: ("profile" | "clone" | "production" | "confirmed")[];
  stores?: { store: string; files: number; bytes: number }[];
}

export type HistoryLine = StartedEntry | FinishedEntry | BlockedEntry | ClassEntry;

/** The first line of a file this version wrote: its older lines are scrubbed (B-252), by the scrub version `scrub`. Readers skip it. */
export interface ScrubbedMarker {
  v: LineVersion;
  kind: "scrubbed";
  at: string;
  scrub: number;
  /** FIX-250: the masking that masked the file's text (src/mask); a marker without it is older than every masking. */
  mask?: number;
}

/**
 * What scrub version 3 writes in place of a part it drops (FIX-057): a part readers show nothing
 * of. It keeps the part's size in bytes, and its time and run id only in the form this CLI writes
 * them; nothing else of the part. Readers skip it as they skip the marker.
 */
export interface DroppedLine {
  v: LineVersion;
  kind: "dropped";
  scrub: number;
  bytes: number;
  at?: string;
  id?: string;
}

/** One run as read back: the started line merged with its finished line. */
export interface HistoryRecord {
  id: string;
  at: string;
  command: HistoryCommand | "class" | "legacy";
  status: "finished" | "incomplete" | "blocked" | "legacy";
  decision?: "blocked";
  ok?: boolean;
  failure?: string;
  ran?: string;
  durationMs?: number;
  /** The started line's `scriptHmac` (B-239). */
  scriptHmac?: string;
  /** B-038: a generated script's generator and its story and step, as the started line names them, and why it keeps no text. */
  generated?: GeneratedBy;
  story?: StoryStep;
  note?: typeof GENERATED_NOTE;
  started?: StartedEntry;
  finished?: FinishedEntry;
  blocked?: BlockedEntry;
  /** B-271: a change of the data class. */
  class?: ClassEntry;
  legacy?: unknown;
}

/**
 * The file calls of the durable append (B-024): node:fs, or a test's stand-in that injects faults
 * (the CLI passes CliDeps.fs, which no variable or option reaches).
 */
export interface HistoryFs {
  openSync(path: string, flags: number, mode?: number): number;
  readSync(fd: number, buffer: Uint8Array, offset: number, length: number, position: number): number;
  writeSync(fd: number, buffer: Uint8Array, offset: number, length: number): number;
  fsyncSync(fd: number): void;
  closeSync(fd: number): void;
  fstatSync(fd: number): { isFile(): boolean; size: number };
  mkdirSync(path: string, options: { recursive: true; mode: number }): string | undefined;
}

const { O_APPEND, O_CREAT, O_EXCL, O_RDONLY, O_RDWR, O_TRUNC, O_WRONLY } = constants;
/** An open never waits for the other end of a pipe (FIX-058); 0 where the platform has no such flag. */
const NONBLOCK: number = constants.O_NONBLOCK ?? 0;

const NODE_FS: HistoryFs = { openSync, readSync, writeSync, fsyncSync, closeSync, fstatSync, mkdirSync };

/** Where the history functions look and how they wait (B-252). */
export interface HistoryOptions {
  /** The old layout's history folder, swept with the history folder. */
  legacy?: string;
  /** Milliseconds since the epoch, for the marker lines (default: now). */
  now?: number;
  /** How long to wait for another process that holds a file's lock (a scrub, a purge or an append). */
  lockWaitMs?: number;
  /** The durable append's file calls (B-024): node:fs unless a test injects faults. */
  fs?: HistoryFs;
  /** The lock's clock, liveness check and file calls (tests inject them; B-022). */
  lock?: LockOptions;
  /** A line longer than this many bytes is never built as a string. */
  maxLine?: number;
  /** A line that is not JSON is cut into at most this many pieces; one that would need more is not cut (FIX-022). */
  maxPieces?: number;
  /** Gets a warning for each file the sweep could not scrub (it is tried again later). */
  warn?: (message: string) => void;
  /**
   * B-239: the history key of a v2 started line's host, for the `scriptHmac` the sweep writes in
   * place of its plain `scriptSha256` (only a key that exists and whose stores are that host's own;
   * the CLI passes keys.ts journalKey). Without one, the plain hash is dropped and nothing replaces it.
   */
  keyOf?: (host: string) => DerivedKey | undefined;
  /**
   * FIX-161: when the instance key of a host was bound (keys.ts journalBoundAt), an ISO time; undefined when it has no readable
   * binding to that host. A v2 line's `scriptHmac` was written by the sweep, under the binding of the time of the sweep: a line
   * older than the binding (or one with no binding to name) reads without it, as `unknown`. Not given: no line is judged so.
   */
  boundAt?: (host: string) => string | undefined;
}

/** What the sweep passes down: `oldLayout` in the old layout's folder, where this version writes nothing but a scrub. */
interface SweepOptions extends HistoryOptions {
  oldLayout?: true;
  /**
   * FIX-250: the rewrite masks each line's text again by the current masking, as the file's marker names an older one
   * or an older scrub (FIX-272), or none. The marker is the authority: a file it names the current scrub and masking
   * for is never masked again, even where masking a line once more would change it.
   */
  remask?: true;
}

/**
 * The scrub rule's version; a marker with a lower one (or none) makes the next history read or
 * write scrub the file again. 1: B-252. 2 (B-239): the plain script, input and file hashes of v2
 * lines go too. 3 (FIX-057): no part of a line is kept as it was unless it is JSON. 4 (FIX-272): every free-text
 * string of a line, at any depth, is masked again as `history show` reads it, so a file a shallower sweep marked
 * is swept once more. 5 (FIX-186): a JSON part keeps only its kind's members and is written as JSON.stringify writes
 * its value, and a line of no kind this CLI writes is dropped, so a file an earlier version found clean is judged again.
 * 6 (FIX-170): a write's `started` line has `posted`, which a version 5 rewrite would drop.
 */
const SCRUB_VERSION = 6;
export const HISTORY_LOCK_WAIT_MS = 10_000;
/** A scrub or purge renews its file's lock at least this often while it streams; the lock's TTL is this plus LOCK_GRACE_MS (B-022). */
const HISTORY_RENEW_MS = 10_000;
export const HISTORY_LOCK_TTL_MS = HISTORY_RENEW_MS + LOCK_GRACE_MS;
/** The installation key for result fingerprints, in the config folder (B-025 keeps it in src/keys.ts). */
export const HISTORY_KEY_FILE = INSTALL_KEY_FILE;
/** In the history folder: the old layout's history folder has been swept. */
const LEGACY_SWEPT_FILE = ".legacy-scrubbed";
/** History files are read in chunks of this size, never whole. */
const CHUNK_BYTES = 64 * 1024;
/** A longer line is never built as a string; only a result kept before B-252 gets that long. */
export const MAX_LINE_BYTES = 64 * 1024 * 1024;
/** What an oversized line keeps of its start, to say what it was. */
const HEAD_BYTES = 64 * 1024;
/** A line that is not JSON is cut into at most this many pieces; one that would need more is not cut (FIX-022). */
const MAX_LINE_PIECES = 1024;
/** The cut follows a piece's objects and arrays this deep; past that it cuts nothing more of the line (FIX-022). */
const MAX_NESTING = 512;
/** Where a glued line may be cut: before each `{"v":`. */
const PIECE_START = '{"v":';
/** How every line this CLI appends starts, in each version readers take: JSON.stringify writes `v` and `kind` first. */
const ENTRY_HEADS = [2, HISTORY_VERSION].map((v) => `{"v":${v},"kind":"`);
const ENTRY_KINDS = ["started", "finished", "blocked", "class", "scrubbed"].map((kind) => `${kind}"`);

/**
 * B-239: the one warning a set `AI4SNOW_HISTORY_RESULTS` gets, in `run` and `doctor`: the variable
 * once kept result values (B-211) and is read nowhere else. Undefined when it is not set.
 */
export function historyResultsWarning(env: Readonly<Record<string, string | undefined>>): string | undefined {
  return env.AI4SNOW_HISTORY_RESULTS === undefined
    ? undefined
    : "AI4SNOW_HISTORY_RESULTS is set and ignored: the history keeps no result value on any profile, and no variable changes that; unset it";
}

export function historyFile(instance: string, home: string = dataHome()): string {
  return path.join(home, "history", `${instance}.jsonl`);
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function newRunId(): string {
  return randomUUID();
}

function errorCode(error: unknown): unknown {
  return (error as { code?: unknown }).code;
}

function reason(error: unknown): string {
  const code = errorCode(error);
  return typeof code === "string" ? code : error instanceof Error ? error.message : String(error);
}

/** The key of a map shape: `{"<map>": "number", "size": 120}`. */
const MAP_SHAPE = "<map>";
const KINDS = new Set(["array", "boolean", "none", "null", "number", "object", "string", "unknown"]);
/** The last key of a shape recorded before B-252 that had more than 30 keys ("12 more keys"). */
const OLD_MORE = "…";
const PLAIN = /^(null|string|number|boolean|object|undefined|unknown|array\(\d+\))$/;

function kindName(value: unknown): string {
  if (value === null) return "null";
  return Array.isArray(value) ? "array" : typeof value;
}

/** The value types of a map, sorted and joined: "number", "number|string" ("none" when empty). */
function kinds(names: string[]): string {
  return [...new Set(names)].sort().join("|") || "none";
}

function typeName(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return `array(${value.length})`;
  return typeof value;
}

/** Second level: "array(500) of object", "map(12) of number", "map(0)", "string". */
function describe(value: unknown): string {
  if (Array.isArray(value)) {
    if (value.length === 0) return "array(0)";
    const first: unknown = value[0];
    return `array(${value.length}) of ${first !== null && typeof first === "object" && !Array.isArray(first) ? "object" : typeName(first)}`;
  }
  if (value !== null && typeof value === "object") {
    const items = Object.values(value as Record<string, unknown>);
    return items.length ? `map(${items.length}) of ${kinds(items.map(kindName))}` : "map(0)";
  }
  return typeName(value);
}

/**
 * The shape a history line keeps of a result (B-252): types, two levels deep, and never a key
 * name. Every object is a map, `{"<map>": "number", "size": 120}` at the top and
 * "map(120) of number" below it; an array is described by its length and its first item's type.
 * Any key can be picked by the data (which of these users are admins), and the keys a script
 * writes itself are in the script the `started` line keeps. Stdout keeps resultShape.
 */
export function historyShape(value: unknown): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return describe(value);
  const items = Object.values(value as Record<string, unknown>);
  return { [MAP_SHAPE]: kinds(items.map(kindName)), size: items.length };
}

function descriptorKind(text: unknown): string {
  if (typeof text !== "string") return "unknown";
  if (text.startsWith("array(")) return "array";
  if (text.startsWith("object") || text.startsWith("map")) return "object";
  return KINDS.has(text) ? text : "unknown";
}

function kindsText(value: unknown): string {
  return typeof value === "string" && value.split("|").every((name) => KINDS.has(name)) ? value : "unknown";
}

/** One descriptor of an old shape without key names; text it does not know becomes "unknown". */
function scrubDescriptor(text: unknown): string {
  if (typeof text !== "string") return "unknown";
  if (PLAIN.test(text) || text === "map" || text === "map(0)") return text;
  const [, length, item = ""] = /^array\((\d+)\) of ([\s\S]*)$/.exec(text) ?? [];
  if (length !== undefined) return `array(${length}) of ${item.startsWith("{") || item.startsWith("object") ? "object" : PLAIN.test(item) ? item : "unknown"}`;
  if (text === "object {}") return "map(0)";
  // An old key list ("object {a,b,…}") gives neither the value types nor, reliably, the count.
  if (text.startsWith("object {")) return "map";
  const [map, types] = /^map\(\d+\) of ([\s\S]*)$/.exec(text) ?? [];
  return map !== undefined && kindsText(types) === types ? text : "unknown";
}

/**
 * A shape recorded before B-252 (the key names of up to 30 keys per level) by the rule of
 * historyShape: every object a map. A shape already rewritten comes back equal.
 */
export function scrubShape(shape: unknown): unknown {
  if (shape === null || typeof shape !== "object" || Array.isArray(shape)) return scrubDescriptor(shape);
  const record = shape as Record<string, unknown>;
  if (Object.hasOwn(record, MAP_SHAPE)) {
    const size = record.size;
    return { [MAP_SHAPE]: kindsText(record[MAP_SHAPE]), size: typeof size === "number" && Number.isSafeInteger(size) && size >= 0 ? size : 0 };
  }
  const named = Object.keys(record).filter((key) => key !== OLD_MORE);
  const rest = record[OLD_MORE];
  const more = typeof rest === "string" ? Number.parseInt(rest, 10) : 0;
  return { [MAP_SHAPE]: kinds(named.map((key) => descriptorKind(record[key]))), size: named.length + (Number.isSafeInteger(more) && more > 0 ? more : 0) };
}

/** JSON with object keys sorted at every depth (by UTF-16 code unit), the text a result fingerprint is of (B-239). */
export function canonicalResult(value: unknown): string {
  const sorted = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(sorted);
    if (item === null || typeof item !== "object") return item;
    const record = item as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, sorted(record[key])]),
    );
  };
  return JSON.stringify(sorted(value)) ?? "null";
}

/**
 * What a finished line keeps of a result: its shape, size and keyed fingerprint, never the value
 * (B-252). `value` is the result as masked for every output (redactRun, at most 256 levels deep):
 * the fingerprint is an HMAC of its canonical JSON, and `maskVersion` names that masking (B-239).
 */
export function recordResult(returned: boolean, value: unknown, key?: DerivedKey): ResultRecord {
  if (!returned) return { returned: false };
  const json = JSON.stringify(value) ?? "null";
  return {
    returned: true,
    shape: historyShape(value),
    bytes: Buffer.byteLength(json),
    ...(key ? { hmac: keyedFingerprint(key, canonicalResult(value)), maskVersion: MASK_VERSION } : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * An old finished line's result (B-211 wrote a plain sha256, and the value with
 * AI4SNOW_HISTORY_RESULTS=full) without them, its shape without key names. A result this
 * version wrote has neither and comes back as it is (the same object).
 */
function scrubResult(result: Record<string, unknown>): Record<string, unknown> {
  if (!("sha256" in result) && !("value" in result)) return result;
  if (result.returned !== true) return { returned: false };
  return {
    returned: true,
    shape: "value" in result ? historyShape(result.value) : scrubShape(result.shape),
    ...(typeof result.bytes === "number" ? { bytes: result.bytes } : {}),
  };
}

/** The fields of a 0.1 run result that hold no instance data. */
const LEGACY_KEPT = ["ok", "instance", "failure", "ran", "cancel", "message", "scope", "historyId", "durationMs"];

/** A 0.1 line's `result` (the whole run result: value, logs, error) cut down to what a finished line keeps. */
function scrubLegacyResult(result: Record<string, unknown>): Record<string, unknown> {
  // A placeholder's result keeps its size alone (FIX-186: nothing else an edit put beside it).
  if (Object.hasOwn(result, "oversized") || Object.hasOwn(result, "unreadable")) {
    const size = cutMembers(result, PLACEHOLDER_CUTS);
    // One whose size is no scalar holds nothing: as a result that returned nothing, which a second sweep keeps.
    return Object.keys(size).length ? size : { returned: false };
  }
  const kept = Object.fromEntries(LEGACY_KEPT.filter((key) => key in result).map((key) => [key, result[key]]));
  if ("result" in result) {
    const json = JSON.stringify(result.result) ?? "null";
    return { ...kept, returned: true, shape: historyShape(result.result), bytes: Buffer.byteLength(json) };
  }
  if (result.returned !== true) return { ...kept, returned: false };
  return { ...kept, returned: true, shape: scrubShape(result.shape), ...(typeof result.bytes === "number" ? { bytes: result.bytes } : {}) };
}

/** A v2 line's `flags.files` without the plain hash of each file (B-239); the same flags when none has one. */
function scrubFiles(flags: unknown): unknown {
  if (!isRecord(flags) || !Array.isArray(flags.files)) return flags;
  const files = flags.files as unknown[];
  if (!files.some((file) => isRecord(file) && "sha256" in file)) return flags;
  return {
    ...flags,
    files: files.map((file) => (isRecord(file) && "sha256" in file ? Object.fromEntries(Object.entries(file).filter(([name]) => name !== "sha256")) : file)),
  };
}

/**
 * A v2 started or blocked line without the plain hashes B-239 replaces: `scriptSha256` becomes
 * `scriptHmac`, an HMAC of the stored script under its host's key, when the line keeps the script as
 * sent (not masked) and `keyOf` gives a key; `inputHash` and each file's `sha256` go. The same
 * object when the line holds none of them.
 */
function scrubHashes(line: Record<string, unknown>, keyOf?: HistoryOptions["keyOf"]): Record<string, unknown> {
  const flags = scrubFiles(line.flags);
  if (!("scriptSha256" in line) && !("inputHash" in line) && flags === line.flags) return line;
  const { scriptSha256: _script, inputHash: _input, ...rest } = line;
  let scriptHmac: string | undefined;
  if (line.kind === "started" && typeof line.script === "string" && line.scriptMasked !== true && typeof line.host === "string" && !("scriptHmac" in line)) {
    let key: DerivedKey | undefined;
    try {
      key = keyOf?.(line.host);
    } catch {
      key = undefined;
    }
    if (key) scriptHmac = keyedFingerprint(key, line.script);
  }
  return { ...rest, ...(flags !== line.flags ? { flags } : {}), ...(scriptHmac ? { scriptHmac } : {}) };
}

/**
 * A stored line as B-252 keeps it: an old finished line without the result's value and plain
 * hash, its shape without key names; a 0.1 line (`{at, options, script, result}`, before history
 * v2) with its run result cut down the same way. Every other line, and every line this version
 * wrote, comes back as it is (the same object); a scrubbed line comes back equal.
 */
export function scrubLine(line: unknown, keyOf?: HistoryOptions["keyOf"]): unknown {
  if (!isRecord(line)) return line;
  // Every version: a v3 line never holds a plain hash of what these name, but one that does (an older CLI's append after the marker, an edit) loses it too.
  if (isLineVersion(line.v) && (line.kind === "started" || line.kind === "blocked")) return scrubHashes(line, keyOf);
  if (isLineVersion(line.v)) {
    if (line.kind !== "finished" || !isRecord(line.result)) return line;
    const result = scrubResult(line.result);
    return result === line.result ? line : { ...line, result };
  }
  if (line.v === undefined && isRecord(line.result)) return { ...line, result: scrubLegacyResult(line.result) };
  return line;
}

/**
 * FIX-250, FIX-272: a line's free text masked again by the current masking, as `history show` reads it (src/history-view.ts
 * maskStored): every string at any depth that is no fixed-form member or fingerprint, a flag's or one nested in a member
 * an older CLI or an edit left too, and the whole value of a member whose name names a secret, so that a value an older
 * masking or a shallower sweep let through is no longer on disk and show's second pass changes nothing. Ids, hashes,
 * times, codes and the members' names keep their text. A script that changes names the current masking
 * (`scriptMasked`, `maskVersion`), as one masked when written does. The same object when nothing changes.
 */
function maskedAgain(line: unknown): unknown {
  if (!isRecord(line) || isMarker(line) || isDropped(line)) return line;
  let next = maskStored(line, ["script"]);
  if (typeof line.script === "string") {
    const script = shownText("script", line.script, line);
    if (script !== line.script) next = { ...next, script, scriptMasked: true, maskVersion: MASK_VERSION };
  }
  return next;
}

function isMarker(line: unknown): boolean {
  return isRecord(line) && isLineVersion(line.v) && line.kind === "scrubbed";
}

/**
 * FIX-186: how a member is kept: its value as kept, or undefined to leave the member out. A scalar member keeps only a
 * scalar; a closed object (an outcome, a result) only its own members, each by its own cut; an open object (`flags`,
 * `analysis`, which carry what each command adds) any member but an own `__proto__`, at any depth.
 */
type Cut = (value: unknown) => unknown;
/** The cut of each member of a kind of line, an object, or an array's items: a member the type gains and the list lacks fails the build. */
type Cuts<T> = Readonly<Record<keyof T, Cut>>;
const scalar: Cut = (value) => (value === null || ["string", "number", "boolean"].includes(typeof value) ? value : undefined);
const open: Cut = (value) => (isRecord(value) ? withoutProto(value) : undefined);
/** The members a closed object's cut keeps, and an array's item cut: what historyLineMembers names. */
const MEMBERS = new WeakMap<Cut, Readonly<Record<string, Cut>>>();
const ITEMS = new WeakMap<Cut, Cut>();
const closed = (cuts: Readonly<Record<string, Cut>>): Cut => {
  const cut: Cut = (value) => (isRecord(value) ? cutMembers(value, cuts) : undefined);
  MEMBERS.set(cut, cuts);
  return cut;
};
const listOf = (item: Cut): Cut => {
  const cut: Cut = (value) => {
    if (!Array.isArray(value)) return undefined;
    const items = (value as unknown[]).map(item);
    return items.every((kept, i) => kept === value[i]) ? value : items.filter((kept) => kept !== undefined);
  };
  ITEMS.set(cut, item);
  return cut;
};
/** A result's shape (B-252): a type's name, or a map's kinds and size, as scrubShape keeps it. */
const shapeCut: Cut = (value) => {
  const shape = scrubShape(value);
  return JSON.stringify(shape) === JSON.stringify(value) ? value : shape;
};

/**
 * `record` with only the own members `cuts` names, each as its cut keeps it, in the order they stand (so a line this CLI
 * wrote keeps its text): the same object when nothing changes. An own `__proto__` is never a member.
 */
function cutMembers(record: Record<string, unknown>, cuts: Readonly<Record<string, Cut>>): Record<string, unknown> {
  let changed = false;
  const kept: [string, unknown][] = [];
  for (const [name, value] of Object.entries(record)) {
    const cut = Object.hasOwn(cuts, name) ? cuts[name] : undefined;
    const member = cut?.(value);
    if (member !== value) changed = true;
    if (member !== undefined) kept.push([name, member]);
  }
  return changed ? Object.fromEntries(kept) : record;
}

/** `value` without an own `__proto__` member at any depth: the same value when it holds none. */
function withoutProto(value: unknown): unknown {
  if (Array.isArray(value)) {
    const items = (value as unknown[]).map(withoutProto);
    return items.every((item, i) => item === value[i]) ? value : items;
  }
  if (!isRecord(value)) return value;
  let changed = false;
  const kept: [string, unknown][] = [];
  for (const [name, item] of Object.entries(value)) {
    const next = name === "__proto__" ? undefined : withoutProto(item);
    if (next !== item) changed = true;
    if (next !== undefined) kept.push([name, next]);
  }
  return changed ? Object.fromEntries(kept) : value;
}

const RESULT_CUTS: Cuts<ResultRecord> = { returned: scalar, maskVersion: scalar, shape: shapeCut, bytes: scalar, hmac: scalar };
/** What a placeholder's result holds (placeholderLine): the size of the line it stands for. */
const PLACEHOLDER_CUTS = { oversized: scalar, unreadable: scalar };
/** The member the view of a line over the limit adds (pieceValue): the line's size. */
const VIEW_CUTS = { oversized: scalar };
const STARTED_CUTS: Cuts<StartedEntry> = {
  v: scalar,
  kind: scalar,
  id: scalar,
  at: scalar,
  command: scalar,
  instance: scalar,
  host: scalar,
  user: scalar,
  cliVersion: scalar,
  dataClass: scalar,
  role: scalar,
  authId: scalar,
  flags: open,
  reason: scalar,
  ticket: scalar,
  ticketWaiver: scalar,
  inputHmac: scalar,
  nonceTag: scalar,
  posted: closed({ sha256: scalar } satisfies Cuts<PostedText>),
  scriptHmac: scalar,
  script: scalar,
  scriptMasked: scalar,
  maskVersion: scalar,
  generated: closed({ name: scalar, version: scalar } satisfies Cuts<GeneratedBy>),
  story: closed({ id: scalar, step: scalar } satisfies Cuts<StoryStep>),
};
const FINISHED_CUTS: Cuts<FinishedEntry> = {
  v: scalar,
  kind: scalar,
  id: scalar,
  at: scalar,
  outcome: closed({ ok: scalar, failure: scalar, ran: scalar, cancel: scalar, message: scalar } satisfies Cuts<Outcome>),
  result: closed({ ...RESULT_CUTS, ...PLACEHOLDER_CUTS }),
  durationMs: scalar,
  historyId: scalar,
  rollbackContext: scalar,
  reversible: scalar,
  rollbackUntil: scalar,
  rollbackUntilSource: scalar,
  historyExpires: scalar,
  historyExpiresSource: scalar,
  instanceTime: closed({ t0: scalar, t1: scalar } satisfies Cuts<NonNullable<FinishedEntry["instanceTime"]>>),
  staleIdentity: closed({ instanceId: scalar } satisfies Cuts<NonNullable<FinishedEntry["staleIdentity"]>>),
};
const BLOCKED_CUTS: Cuts<BlockedEntry> = {
  v: scalar,
  kind: scalar,
  id: scalar,
  at: scalar,
  command: scalar,
  instance: scalar,
  decision: scalar,
  failure: scalar,
  message: scalar,
  flags: open,
  scriptHmac: scalar,
  analysis: open,
};
const CLASS_CUTS: Cuts<ClassEntry> = {
  v: scalar,
  kind: scalar,
  id: scalar,
  at: scalar,
  instance: scalar,
  from: scalar,
  to: scalar,
  role: scalar,
  why: listOf(scalar),
  stores: listOf(closed({ store: scalar, files: scalar, bytes: scalar } satisfies Cuts<NonNullable<ClassEntry["stores"]>[number]>)),
};
const DROPPED_CUTS: Cuts<DroppedLine> = { v: scalar, kind: scalar, scrub: scalar, bytes: scalar, at: scalar, id: scalar };
/**
 * FIX-186: the members each kind of line has, as some version of this CLI writes them (v2 lines lose their plain hashes
 * in scrubLine first), and the `oversized` of a view; a kind that is not here no version writes. A 0.1 line, which has
 * no `v`, holds what 0.1 wrote (`{at, options, script, result}`; its result as scrubLegacyResult leaves it). A member
 * that a later version adds to a kind needs a new SCRUB_VERSION, so that this version leaves that version's files alone
 * rather than drop the member (the test "FIX-186: the members of each kind are pinned with the scrub version").
 */
const LINE_CUTS: ReadonlyMap<string, Readonly<Record<string, Cut>>> = new Map<string, Readonly<Record<string, Cut>>>([
  ["started", { ...STARTED_CUTS, ...VIEW_CUTS }],
  ["finished", { ...FINISHED_CUTS, ...VIEW_CUTS }],
  ["blocked", { ...BLOCKED_CUTS, ...VIEW_CUTS }],
  ["class", { ...CLASS_CUTS, ...VIEW_CUTS }],
  ["dropped", DROPPED_CUTS],
]);
/** The run result's fields a 0.1 line keeps (LEGACY_KEPT, then what scrubLegacyResult adds), each a scalar but the shape. */
const LEGACY_RESULT_CUTS: Readonly<Record<string, Cut>> = {
  ok: scalar,
  instance: scalar,
  failure: scalar,
  ran: scalar,
  cancel: scalar,
  message: scalar,
  scope: scalar,
  historyId: scalar,
  durationMs: scalar,
  returned: scalar,
  shape: shapeCut,
  bytes: scalar,
  ...PLACEHOLDER_CUTS,
};
const LEGACY_CUTS: Readonly<Record<string, Cut>> = {
  at: scalar,
  options: closed({ scope: scalar, rollback: scalar, raw: scalar, timeoutMs: scalar }),
  script: scalar,
  result: closed(LEGACY_RESULT_CUTS),
  ...VIEW_CUTS,
};

/** The members each kind of line keeps and their cuts' names, for the test that pins them with SCRUB_VERSION (FIX-186). */
export function historyLineMembers(): { scrub: number; kinds: Record<string, string[]> } {
  // A closed object's members as `outcome.ok`, an array's items' as `stores[].store`.
  const names = (cuts: Readonly<Record<string, Cut>>, prefix = ""): string[] =>
    Object.entries(cuts).flatMap(([name, cut]) => {
      const item = ITEMS.get(cut);
      const path = `${prefix}${name}${item ? "[]" : ""}`;
      const members = MEMBERS.get(item ?? cut);
      return [path, ...(members ? names(members, `${path}.`) : [])];
    });
  const kinds = Object.fromEntries([...LINE_CUTS, ["0.1", LEGACY_CUTS] as const].map(([kind, cuts]) => [kind, names(cuts).sort()]));
  return { scrub: SCRUB_VERSION, kinds };
}

/**
 * FIX-186: a line as readers take it and the scrub writes it, after scrubLine: of a kind some version of this CLI writes,
 * with only the members that kind has, each of the type it is written with (an outcome, a result, a time pair, a
 * generator, a story step and a class line's stores with only their own members; `flags` and `analysis` without an own
 * `__proto__` at any depth); undefined when it is no such line (a `v` that is neither 2, 3 nor absent, a kind no
 * version writes, or no object), which readers show nothing of and the scrub drops. The rewrite writes the value as
 * JSON.stringify writes it, never the text it was read from, so what only that text held (a member given twice) goes too.
 * The same object when nothing changes.
 */
function knownLine(line: unknown): Record<string, unknown> | undefined {
  if (!isRecord(line)) return undefined;
  let cuts: Readonly<Record<string, Cut>> | undefined;
  if (line.v === undefined) cuts = LEGACY_CUTS;
  else if (isLineVersion(line.v) && typeof line.kind === "string") cuts = LINE_CUTS.get(line.kind);
  return cuts === undefined ? undefined : cutMembers(line, cuts);
}

/** A dropped line (FIX-057): readers skip it where they skip the marker. */
function isDropped(line: unknown): boolean {
  return isRecord(line) && isLineVersion(line.v) && line.kind === "dropped";
}

function parseOne(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Where the JSON value that starts at `start` ends (the index after it), or -1 when `text` ends first. */
function valueEnd(text: string, start: number): number {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++;
      if (i >= text.length) return -1;
      if (depth === 0) return i + 1;
    } else if (c === "{" || c === "[") {
      depth++;
    } else if (c === "}" || c === "]") {
      if (depth === 0) return i;
      if (--depth === 0) return i + 1;
    } else if (c === "," && depth === 0) {
      return i;
    }
  }
  return -1;
}

/** The members of a compact JSON object that `head`, the start of its text, holds completely. */
function leadingMembers(head: string): Record<string, unknown> {
  const members = Object.create(null) as Record<string, unknown>;
  if (!head.startsWith("{")) return members;
  for (let i = 1; head[i] === '"';) {
    const keyEnd = valueEnd(head, i);
    if (keyEnd < 0 || head[keyEnd] !== ":") break;
    const end = valueEnd(head, keyEnd + 1);
    if (end < 0) break;
    const key = parseOne(head.slice(i, keyEnd));
    const value = parseOne(head.slice(keyEnd + 1, end));
    if (typeof key !== "string" || value === undefined) break;
    members[key] = value;
    if (head[end] !== ",") break;
    i = end + 1;
  }
  return members;
}

/**
 * What B-252 keeps of a line it cannot read as a whole: one too long to build (MAX_LINE_BYTES),
 * or one that is not JSON (a write cut short by a crash or a full disk; a line glued onto it is
 * cut off first, FIX-022). A finished line or a 0.1 line, which can hold a whole result, becomes the
 * members its first 64 KiB hold completely (a finished line's id, time and outcome; a 0.1 line's
 * time, options and script) with `result: {"oversized" | "unreadable": <bytes of the line>}`,
 * each only when it has the type this CLI writes there (PLACEHOLDER_TYPES). Any other line holds
 * no result: undefined.
 */
function placeholderLine(head: string, bytes: number, why: "oversized" | "unreadable"): Record<string, unknown> | undefined {
  const members = leadingMembers(head);
  const keep = (names: string[]): Record<string, unknown> =>
    Object.fromEntries(names.filter((name) => Object.hasOwn(members, name) && PLACEHOLDER_TYPES[name]?.(members[name])).map((name) => [name, members[name]]));
  if (!holdsResult(members)) return undefined;
  if (isLineVersion(members.v)) return { ...keep(["v", "kind", "id", "at", "outcome"]), result: { [why]: bytes } };
  return { ...keep(["at", "options", "script"]), result: { [why]: bytes } };
}

const isString = (value: unknown): boolean => typeof value === "string";
const isScalar = (value: unknown): boolean => value === null || ["string", "number", "boolean"].includes(typeof value);
/** The members an outcome has, as this CLI writes it (Outcome). */
const OUTCOME_KEYS = new Set(["ok", "failure", "ran", "cancel", "message"]);
/** The members 0.1 wrote in a line's options. */
const OPTIONS_KEYS = new Set(["scope", "rollback", "raw", "timeoutMs"]);
/** An object of scalars with only the members `known` names, as this CLI writes an outcome and 0.1 wrote its options. */
const isFlat =
  (known: ReadonlySet<string>) =>
  (value: unknown): boolean =>
    isRecord(value) && Object.entries(value).every(([name, item]) => known.has(name) && isScalar(item));
/**
 * The type of each member a placeholder keeps, as this CLI writes it (holdsResult also checks `v`
 * and `kind`). A line cut short just where such a value starts reads the line glued on there as
 * that member (FIX-022): a member of another type, or an object with a member this CLI never
 * writes there, is left out (B-239).
 */
const PLACEHOLDER_TYPES: Record<string, (value: unknown) => boolean> = {
  v: isLineVersion,
  kind: isString,
  id: isString,
  at: isString,
  script: isString,
  outcome: isFlat(OUTCOME_KEYS),
  options: isFlat(OPTIONS_KEYS),
};

/** True when a line's leading members make it a finished line or a 0.1 line, the kinds that can hold a whole result. */
function holdsResult(members: Record<string, unknown>): boolean {
  return (isLineVersion(members.v) && members.kind === "finished") || (members.v === undefined && typeof members.at === "string");
}

/** A time as `Date.prototype.toISOString` writes it, and a run id as `randomUUID` writes it (newRunId). */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function isIsoTime(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_TIME.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}

/**
 * The dropped line of a part (FIX-057), from its start (`head`) and its size: the part's time and
 * run id only when its leading members hold them exactly as this CLI writes them, else neither.
 */
function droppedLine(head: string, bytes: number): DroppedLine {
  const { at, id } = leadingMembers(head);
  return {
    v: HISTORY_VERSION,
    kind: "dropped",
    scrub: SCRUB_VERSION,
    bytes,
    ...(isIsoTime(at) ? { at } : {}),
    ...(typeof id === "string" && RUN_ID.test(id) ? { id } : {}),
  };
}

/** A line of a history file: its text, or the start of a line longer than the limit. */
type FileLine = { text: string; offset: number; bytes: number } | { head: string; offset: number; bytes: number };

/**
 * The non-blank lines of an open history file, read in 64 KiB chunks; a line over `maxLine` bytes comes
 * as its head. `from` (the start of a line) and `to` bound the part of the file that is read. Returns
 * the byte after the last line end in it.
 */
function* fileLines(fd: number, maxLine: number, from = 0, to = Number.POSITIVE_INFINITY): Generator<FileLine, number> {
  const chunk = Buffer.alloc(CHUNK_BYTES);
  let parts: Buffer[] = [];
  let head: Buffer | undefined;
  let bytes = 0;
  let start = from;
  const line = (): FileLine | undefined => {
    if (head) return { head: head.toString("utf8"), offset: start, bytes };
    const text = Buffer.concat(parts).toString("utf8");
    return text.trim() ? { text, offset: start, bytes } : undefined;
  };
  for (let position = from; position < to;) {
    const read = readSync(fd, chunk, 0, Math.min(CHUNK_BYTES, to - position), position);
    if (read === 0) break;
    const view = chunk.subarray(0, read);
    for (let at = 0; at < read;) {
      const newline = view.indexOf(0x0a, at);
      const piece = view.subarray(at, newline < 0 ? read : newline);
      if (!head && bytes + piece.length > maxLine) {
        head = Buffer.concat([...parts, piece], Math.min(HEAD_BYTES, bytes + piece.length));
        parts = [];
      } else if (head && head.length < HEAD_BYTES) {
        head = Buffer.concat([head, piece.subarray(0, HEAD_BYTES - head.length)]);
      } else if (!head) {
        parts.push(Buffer.from(piece));
      }
      bytes += piece.length;
      if (newline < 0) break;
      const done = line();
      if (done) yield done;
      [parts, head, bytes, start, at] = [[], undefined, 0, position + newline + 1, newline + 1];
    }
    position += read;
  }
  const done = bytes ? line() : undefined;
  if (done) yield done;
  return start;
}

/** True when a line as this CLI appends it starts at `at`. */
function startsEntry(text: string, at: number): boolean {
  return ENTRY_HEADS.some((head) => text.startsWith(head, at) && ENTRY_KINDS.some((kind) => text.startsWith(kind, at + head.length)));
}

/** What the JSON grammar lets come next after the text of a piece so far. */
type Expect = "value" | "value-or-close" | "key-or-close" | "key" | "colon" | "comma-or-close" | "end";
const OBJECT = 1;
const ARRAY = 2;
const LITERAL = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)$/;
const LITERAL_CHAR = /[\w.+-]/;

/**
 * A line that is not JSON, cut where a line was glued onto it (FIX-022). The text since a piece
 * began is read by the JSON grammar, and a `{"v":` is a cut only where it cannot go on with that
 * text: after one whole JSON value; or, when a line as this CLI appends one starts there, inside
 * a string, a number or a literal, or where a key, a `:`, a `,` or a closing bracket must come.
 * Where a value may start (after `:`, `[` or a `,` in an array) it may be an object inside a
 * value, such as a row of a result kept before B-252, so the line is never cut there; nor after
 * text that is not JSON, or deeper than MAX_NESTING. A line that would be cut into more than
 * `maxPieces` pieces is not cut at all. One pass: each character is read once.
 */
function gluedPieces(text: string, maxPieces: number): string[] {
  const cuts = [0];
  const stack = new Uint8Array(MAX_NESTING);
  let depth = 0;
  let expect: Expect = "value";
  let inString = false;
  let key = false;
  let escaped = false;
  let literal = -1;
  for (let i = 0, next = text.indexOf(PIECE_START, 1); next > 0; i++) {
    if (i === next) {
      const whole = expect === "end";
      const cannotGoOn = inString || literal >= 0 || expect === "key-or-close" || expect === "key" || expect === "colon" || expect === "comma-or-close";
      if (whole || (cannotGoOn && startsEntry(text, i))) {
        if (!(cuts.length < maxPieces)) return [text];
        cuts.push(i);
        [depth, expect, inString, escaped, literal] = [0, "value", false, false, -1];
      }
      next = text.indexOf(PIECE_START, i + 1);
    }
    const c = text[i] ?? "";
    if (inString) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') [inString, expect] = [false, key ? "colon" : depth ? "comma-or-close" : "end"];
      continue;
    }
    if (literal >= 0) {
      if (LITERAL_CHAR.test(c)) continue;
      if (!LITERAL.test(text.slice(literal, i))) break;
      [literal, expect] = [-1, depth ? "comma-or-close" : "end"];
    }
    // Anything the grammar does not allow ends the cut: no later `{"v":` of this line is cut.
    const valueMayStart: boolean = expect === "value" || expect === "value-or-close";
    if (c === " " || c === "\t" || c === "\r") continue;
    if (c === "{" || c === "[") {
      if (!valueMayStart || depth === MAX_NESTING) break;
      stack[depth++] = c === "{" ? OBJECT : ARRAY;
      expect = c === "{" ? "key-or-close" : "value-or-close";
    } else if (c === "}" || c === "]") {
      const open = c === "}" ? OBJECT : ARRAY;
      if (stack[depth - 1] !== open || !(expect === "comma-or-close" || expect === (open === OBJECT ? "key-or-close" : "value-or-close"))) break;
      expect = --depth ? "comma-or-close" : "end";
    } else if (c === ",") {
      if (expect !== "comma-or-close") break;
      expect = stack[depth - 1] === ARRAY ? "value" : "key";
    } else if (c === ":") {
      if (expect !== "colon") break;
      expect = "value";
    } else if (c === '"') {
      if (!valueMayStart && expect !== "key" && expect !== "key-or-close") break;
      [inString, key] = [true, !valueMayStart];
    } else if (valueMayStart && LITERAL_CHAR.test(c)) {
      literal = i;
    } else {
      break;
    }
  }
  return cuts.map((at, index) => text.slice(at, cuts[index + 1]));
}

/** A line, or a piece of a glued one: its text and value (undefined when it is not JSON), or the head of a line over the limit. */
type Piece = { text: string; parsed: unknown; bytes: number } | { head: string; bytes: number };

/**
 * The pieces of a line: the line itself when it is JSON or too long to build, else its glued
 * pieces. Readers show nothing of a piece that is not JSON and holds no result, and scrub
 * version 3 drops it (FIX-022 left such a piece out of the scrub and the purge after a start that
 * can hold a result, as it may hold the rest of that result; FIX-057 drops each one wherever it
 * sits, and records that it did).
 */
function linePieces(line: FileLine, maxPieces: number): Piece[] {
  if (!("text" in line)) return [line];
  const parsed = parseBounded(line.text);
  const texts = parsed === undefined ? gluedPieces(line.text, maxPieces) : [];
  if (texts.length < 2) return [{ text: line.text, parsed, bytes: line.bytes }];
  return texts.map((text) => ({ text, parsed: parseBounded(text), bytes: Buffer.byteLength(text) }));
}

/**
 * The value of a piece's text, undefined when it is not JSON; and, before any parse, for text nested deeper than
 * MAX_NESTING, as the grammar scan bounds it (FIX-186): such text is never parsed whole, which for a line of tens of
 * MiB of brackets took seconds and gigabytes. One pass over the text, strings skipped; a closing bracket with none open
 * makes it no JSON as well.
 */
function parseBounded(text: string): unknown {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 0x22) {
      for (i++; i < text.length; i++) {
        const d = text.charCodeAt(i);
        if (d === 0x5c) i++;
        else if (d === 0x22) break;
      }
    } else if (c === 0x7b || c === 0x5b) {
      if (++depth > MAX_NESTING) return undefined;
    } else if ((c === 0x7d || c === 0x5d) && --depth < 0) {
      return undefined;
    }
  }
  return parseOne(text);
}

/** The start of a piece, for the members it holds completely. */
function pieceHead(piece: Piece): string {
  return "text" in piece ? piece.text.slice(0, HEAD_BYTES) : piece.head;
}

/**
 * Whether readers show a member of an oversized line: a scalar, or an object whose members are scalars, arrays of scalars
 * or arrays of objects of scalars, such as `flags` and a blocked line's `analysis` (FIX-059). Never an object with a
 * `result` at either level: a line glued on where a value starts is not shown.
 */
function isShown(value: unknown): boolean {
  const flat = (item: unknown): boolean => isRecord(item) && !Object.hasOwn(item, "result") && Object.values(item).every(isScalar);
  const list = (item: unknown): boolean => Array.isArray(item) && item.every((one) => isScalar(one) || flat(one));
  return isScalar(value) || (isRecord(value) && !Object.hasOwn(value, "result") && Object.values(value).every((item) => isScalar(item) || list(item)));
}

/**
 * A piece as readers take it: its value, else what B-252 keeps of an unreadable or oversized line
 * (undefined: nothing). Of an oversized line that holds no result, only the members
 * that isShown takes are shown, never one named `result`: a line glued on where a value starts is never one.
 * The view is built from the line's first 64 KiB, so it stays far below the size limit; scrub
 * version 3 writes it in place of the line (FIX-057).
 */
function pieceValue(piece: Piece): unknown {
  if (!("text" in piece)) {
    // `posted` goes whole (FIX-170): without its hash, which the next line drops, it says nothing.
    const shown = Object.entries(leadingMembers(piece.head)).filter(([name, value]) => name !== "result" && name !== "posted" && isShown(value));
    // Without plain hashes at any level.
    const view = JSON.parse(JSON.stringify(Object.fromEntries(shown)), (name, item: unknown) => (PLAIN_HASH_NAMES.has(name) ? undefined : item)) as object;
    return placeholderLine(piece.head, piece.bytes, "oversized") ?? { ...view, oversized: piece.bytes };
  }
  return piece.parsed ?? placeholderLine(pieceHead(piece), piece.bytes, "unreadable");
}

/** Writes every byte of `data`, continuing after a short write; a write that makes no progress is an EIO. */
function writeAll(fd: number, data: Buffer, fs: Pick<HistoryFs, "writeSync"> = NODE_FS): void {
  for (let offset = 0; offset < data.length;) {
    const written = fs.writeSync(fd, data, offset, data.length - offset);
    if (!(written > 0)) throw Object.assign(new Error("no progress"), { code: "EIO" });
    offset += written;
  }
}

/** A history file that is no regular file: the person's to move away (exit 64), an I/O failure for a write (`code`). */
export class NotAFileError extends ConfigError {
  readonly code = "EISDIR";
  constructor(file: string) {
    super(`the history file ${path.basename(file)} is not a regular file`, "move it out of the history folder, then run the command again");
    this.name = "NotAFileError";
  }
}

/**
 * Opens a history file to read it, without waiting for a pipe's writer; what is no regular file is refused (FIX-058):
 * a pipe, or a link to a device, whose read may never end.
 */
function openToRead(file: string): number {
  const fd = openSync(file, O_RDONLY | NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new NotAFileError(file);
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  return fd;
}

/** Flushes a folder's entries (a rename) to disk; Windows cannot open a folder for that. */
function syncFolder(dir: string): void {
  if (process.platform === "win32") return;
  let fd: number | undefined;
  try {
    fd = openSync(dir, "r");
    fsyncSync(fd);
  } catch {
    /* some file systems refuse; the file itself is flushed */
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * Rewrites a history file line by line, streamed, into a temporary file that is flushed to disk
 * and renamed over it (the folder is flushed too), so a crash leaves the old file or the new one.
 * `map` gives a line's new text, or null to drop it. `lock` is the file's lock: renewed while the
 * rewrite streams, and once more just before the rename, which never happens once the lock was
 * lost (B-022). Returns the size of what it wrote.
 */
function rewriteFile(file: string, first: string, map: (line: FileLine) => string | null, maxLine: number, lock: Lock): number {
  const fence = renewing(lock);
  const temp = `${file}.tmp-${process.pid}`;
  // A rewrite that was interrupted may have left one under this process id. A new file only: never what else stands
  // there, such as a pipe, which the rename would put in the journal's place (FIX-058).
  rmSync(temp, { force: true });
  const target = openSync(temp, O_WRONLY | O_CREAT | O_EXCL, 0o600);
  let source: number | undefined;
  let written = 0;
  try {
    if (process.platform !== "win32") fchmodSync(target, 0o600);
    source = existsSync(file) ? openToRead(file) : undefined;
    let pending = `${first}\n`;
    const flush = (): void => {
      fence(false);
      const data = Buffer.from(pending, "utf8");
      writeAll(target, data);
      written += data.length;
      pending = "";
    };
    if (source !== undefined) {
      for (const line of fileLines(source, maxLine)) {
        const text = map(line);
        if (text === null) continue;
        pending += `${text}\n`;
        if (pending.length > CHUNK_BYTES) flush();
      }
    }
    flush();
    fsyncSync(target);
    fence(true);
  } catch (error) {
    closeSync(target);
    if (source !== undefined) closeSync(source);
    removeTemp(temp);
    throw error;
  }
  closeSync(target);
  if (source !== undefined) closeSync(source);
  try {
    retryFs(() => renameSync(temp, file));
  } catch (error) {
    removeTemp(temp);
    throw error;
  }
  syncFolder(path.dirname(file));
  return written;
}

/** The members that held a plain hash before B-239 (v2 lines, and B-211's results); a write's `posted.sha256` (FIX-170) is no such one. */
const PLAIN_HASH_NAMES = new Set(["scriptSha256", "inputHash", "sha256"]);

/**
 * JSON as a history line holds it: the hidden characters escaped, so a raw view of the file shows them (FIX-072). As it was
 * when only the escapes would make it longer than the limit, past which readers show a line's first members alone.
 */
function lineText(json: string, maxLine = MAX_LINE_BYTES): string {
  const escaped = escapeHiddenInJson(json);
  return escaped !== json && Buffer.byteLength(escaped) > maxLine && Buffer.byteLength(json) <= maxLine ? json : escaped;
}

/**
 * One piece as the rewrite writes it (scrub version 3, FIX-057): its new text and the value
 * readers take from that text, or null for an old marker. JSON is scrubbed (scrubLine: B-252's
 * rule, and B-239's plain hashes and `keyOf`) and cut to the members of its kind (knownLine,
 * FIX-186), and written as JSON.stringify writes that value, hidden characters escaped: its text
 * stays only when it is that text already. A piece that is not JSON, or a line over the limit, becomes what
 * readers show of it (pieceValue: B-252's placeholder, or an oversized line's leading plain
 * members, never a plain hash), scrubbed the same way; and a piece readers show nothing of (text
 * that is not JSON and holds no result, an oversized line that starts as a marker or a dropped
 * line, or JSON that is no line of a kind this CLI writes) becomes its dropped line, which holds no hash.
 * B-239's blanking of the plain hashes of a torn line kept as text has no text left to act on.
 */
function scrubPiece(piece: Piece, { keyOf, maxLine, remask }: SweepOptions): { text: string; value: unknown } | null {
  let known: Record<string, unknown> | undefined;
  if ("text" in piece && piece.parsed !== undefined) {
    if (isMarker(piece.parsed)) return null;
    known = knownLine(scrubLine(piece.parsed, keyOf));
  } else {
    const shown = pieceValue(piece);
    if (shown !== undefined && !isMarker(shown) && !isDropped(shown)) known = knownLine(scrubLine(shown, keyOf));
  }
  const value = known === undefined ? droppedLine(pieceHead(piece), piece.bytes) : remask ? maskedAgain(known) : known;
  // FIX-186: never the text the piece was read from, but the value's own, so text is kept only when it is that already;
  // the blanks around it (a Windows line end), which hold nothing, then stay as they were (FIX-131).
  const text = lineText(JSON.stringify(value), maxLine);
  return { text: "text" in piece && jsonTrimmed(piece.text) === text ? piece.text : text, value };
}

/** `text` without the blanks JSON allows around a value (space, tab, CR, LF) at either end. */
function jsonTrimmed(text: string): string {
  const blank = (at: number): boolean => [0x20, 0x09, 0x0d, 0x0a].includes(text.charCodeAt(at));
  let start = 0;
  let end = text.length;
  while (start < end && blank(start)) start++;
  while (end > start && blank(end - 1)) end--;
  return text.slice(start, end);
}

/**
 * One line scrubbed for the rewrite, piece by piece, each piece of a glued line on a line of its
 * own (FIX-022); `keep` picks the pieces to write by the value readers take from each. Null when
 * nothing is left of it.
 */
function scrubFileLine(line: FileLine, options: SweepOptions, keep: (value: unknown) => boolean = () => true): string | null {
  const texts: string[] = [];
  for (const piece of linePieces(line, options.maxPieces ?? MAX_LINE_PIECES)) {
    const scrubbed = scrubPiece(piece, options);
    if (scrubbed && keep(scrubbed.value)) texts.push(scrubbed.text);
  }
  return texts.length ? texts.join("\n") : null;
}

/** A marker line of this version: its time (a time it keeps, or now), the scrub and the masking (FIX-250). */
function markerLine(at: number | string): string {
  const time = typeof at === "string" ? at : new Date(at).toISOString();
  const marker: ScrubbedMarker = { v: HISTORY_VERSION, kind: "scrubbed", at: time, scrub: SCRUB_VERSION, mask: MASK_VERSION };
  return JSON.stringify(marker);
}

function markerOf(text: string): ScrubbedMarker | undefined {
  const marker = parseOne(text);
  return isMarker(marker) ? (marker as ScrubbedMarker) : undefined;
}

/** The scrub version a marker line names; undefined when the text is no marker. */
function markerVersion(text: string): number | undefined {
  const scrub = markerOf(text)?.scrub;
  return typeof scrub === "number" ? scrub : undefined;
}

/** The masking a marker line names (FIX-250); 0 for one without, which is older than every masking. */
function markerMask(text: string): number {
  const mask = markerOf(text)?.mask;
  return typeof mask === "number" ? mask : 0;
}

/** A marker line of the current scrub and masking, or a later one: a later scrub, whatever masking it names. */
function isCurrentMarker(text: string): boolean {
  const version = markerVersion(text) ?? 0;
  return version > SCRUB_VERSION || (version === SCRUB_VERSION && markerMask(text) >= MASK_VERSION);
}

/** A marker line a newer version wrote: a later scrub, or this scrub with a later masking. Its file is that version's to judge. */
function isNewerMarker(text: string): boolean {
  const version = markerVersion(text) ?? 0;
  return version > SCRUB_VERSION || (version === SCRUB_VERSION && markerMask(text) > MASK_VERSION);
}

/**
 * The first line a rewrite writes: the file's marker when it is current; one that keeps the time of a marker of this
 * scrub whose masking alone is older (FIX-250, as FIX-131 keeps a marker's time); else a new one.
 */
function nextMarker(first: string, now: number): string {
  if (isCurrentMarker(first)) return first;
  const at = markerOf(first)?.at;
  return markerLine(markerVersion(first) === SCRUB_VERSION && isIsoTime(at) ? at : now);
}

/** How many first lines were read (a test counts the sweep's reads of one run, B-239). */
let firstLineReads = 0;

/** The first lines read so far in this process: tests check that a run sweeps a file once (B-239). */
export function historyFirstLineReads(): number {
  return firstLineReads;
}

/** The first line of a file, from its first bytes only ("" when it cannot be read). */
function firstLine(file: string): string {
  let fd: number;
  try {
    fd = openToRead(file);
  } catch {
    return "";
  }
  try {
    return firstLineOf(fd);
  } catch {
    return "";
  } finally {
    closeSync(fd);
  }
}

/** The first line of an open file, from its first 256 bytes. */
function firstLineOf(fd: number): string {
  firstLineReads++;
  const head = Buffer.alloc(256);
  const length = readSync(fd, head, 0, head.length, 0);
  return head.toString("utf8", 0, length).split("\n")[0] ?? "";
}

/**
 * How far this process knows each file clean (FIX-131, src/history-clean.ts), or that a newer version's
 * marker stands on it (`scrub` above SCRUB_VERSION): while its stat is the one noted, the sweep reads
 * nothing of it (B-239), so a run that sweeps before each of its history lines reads each file
 * once. Its own appends keep the note current.
 */
const CLEAN = new Map<string, CleanNote>();

/** How many bytes of lines were read to find them clean (a test bounds them, FIX-131). */
let checkedBytes = 0;

/** The bytes of lines this process read so far to find out whether a file needs the scrub again (FIX-131). */
export function historyCheckedBytes(): number {
  return checkedBytes;
}

/** Runs `step` on a file's descriptor and its stat taken through it (a stat of the path is not comparable with it on Windows under Node 22); undefined when it is no file that can be read. */
function withFile<T>(file: string, step: (fd: number, stat: BigIntStats) => T): T | undefined {
  let fd: number;
  try {
    fd = openToRead(file);
  } catch {
    return undefined;
  }
  try {
    return step(fd, fstatSync(fd, { bigint: true }));
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
}

/** Notes that every line before `offset` of an open file is clean, in this process and, unless the folder is the old layout's, beside the file. */
function noteClean(file: string, fd: number, stat: BigIntStats, offset: number, options: SweepOptions, keep = true): void {
  const tail = tailDigest(fd, offset);
  if (tail === undefined) {
    CLEAN.delete(file);
    return;
  }
  const note: CleanNote = { scrub: SCRUB_VERSION, signature: signatureOf(stat), inode: String(stat.ino), offset, tail };
  CLEAN.set(file, note);
  if (keep && !options.oldLayout) writeCleanNote(file, note);
}

/**
 * After a rewrite under the file's lock: the `written` bytes it wrote are clean. A longer file holds
 * lines a build without the lock appended since, which the next look reads.
 */
function noteRewritten(file: string, written: number, options: SweepOptions): void {
  CLEAN.delete(file);
  withFile(file, (fd, stat) => {
    if (Number(stat.size) === written) noteClean(file, fd, stat, written, options);
  });
}

/** After this process appended a line, whose write took the file from `before` to `after` bytes: still clean when nothing but that line came since it was found so. */
function noteAppended(file: string, before: number, after: number, options: SweepOptions): void {
  const note = CLEAN.get(file);
  if (note === undefined) return;
  if (note.scrub !== SCRUB_VERSION) CLEAN.delete(file);
  else if (note.offset === before)
    withFile(file, (fd, stat) => {
      if (Number(stat.size) === after) noteClean(file, fd, stat, after, options, false);
    });
}

/** True when the rewrite would change nothing of a line. */
function isClean(line: FileLine, options: SweepOptions): boolean {
  return "text" in line && scrubFileLine(line, { ...options, remask: undefined }) === line.text;
}

/**
 * True when the file needs no scrub: it starts with the marker of the current scrub, and the scrub
 * would change none of its lines (FIX-131). Only the lines added since the file was last found
 * clean are read: none while its stat is the one this process noted, else those after the byte the
 * note beside the file names, or every line when no note holds for it. What follows the last line
 * end is read again next time, as an append may still be going on. A file a newer version marked
 * is left to that version, whatever was added to it.
 */
function isScrubbed(file: string, options: SweepOptions): boolean {
  const scrubbed = withFile(file, (fd, stat) => {
    const signature = signatureOf(stat);
    let note = CLEAN.get(file);
    if (note?.signature === signature) return true;
    const first = firstLineOf(fd);
    const version = markerVersion(first) ?? 0;
    if (version < SCRUB_VERSION) return false;
    if (isNewerMarker(first)) {
      CLEAN.set(file, { scrub: version, signature, inode: "", offset: 0, tail: "" });
      return true;
    }
    // A marker of an older masking (FIX-250): its text is masked again once.
    if (markerMask(first) < MASK_VERSION) return false;
    const size = Number(stat.size);
    let from = cleanUpTo(note, SCRUB_VERSION, fd, stat);
    if (from === 0 && !options.oldLayout) {
      // Not known to this process, or rewritten since by another one.
      note = readCleanNote(file);
      from = cleanUpTo(note, SCRUB_VERSION, fd, stat);
    }
    if (from === size) {
      CLEAN.set(file, note as CleanNote);
      return true;
    }
    // The marker's own line is no line to judge.
    const start = Math.max(from, Math.min(size, Buffer.byteLength(first) + 1));
    checkedBytes += size - start;
    const lines = fileLines(fd, options.maxLine ?? MAX_LINE_BYTES, start, size);
    let line = lines.next();
    for (; !line.done; line = lines.next()) if (!isClean(line.value, options)) return false;
    noteClean(file, fd, stat, line.value, options);
    return true;
  });
  if (!scrubbed) CLEAN.delete(file);
  return scrubbed ?? false;
}

/** A history file's lock still held by another process after the wait (B-252; for an append, B-024). */
export class HistoryLockedError extends Error {
  constructor(readonly holder: LockInfo) {
    const { pid, startedAt } = namedHolder(holder);
    super(`the history file is locked by another ai-4-snow process${pid ? ` (pid ${pid})` : ""}${startedAt ? ` since ${startedAt}` : ""}`);
    this.name = "HistoryLockedError";
  }
}

/**
 * A purge that removed no entry (FIX-076): another process held the journal's lock for the whole wait, or took it over
 * before the write that removes them. The holder's process id and start are there when its lock file names them in the
 * form this CLI writes: the file may hold anything, and they are printed.
 */
export class HistoryBusyError extends Error {
  readonly pid?: number;
  readonly startedAt?: string;
  constructor(holder: LockInfo | undefined) {
    super("the journal is locked by another ai-4-snow process, or its lock was lost: no entry was removed");
    this.name = "HistoryBusyError";
    const { pid, startedAt } = namedHolder(holder);
    // Without a process id the file is not one this CLI wrote: its time is the file's own, not a holder's.
    if (pid === undefined) return;
    this.pid = pid;
    if (startedAt !== undefined) this.startedAt = startedAt;
  }
}

/**
 * Takes the history file's lock (B-022: a TTL of HISTORY_LOCK_TTL_MS, renewed while a rewrite
 * streams), waiting while another process holds it; still held after the wait: HistoryLockedError.
 */
function lockHistory(file: string, options: HistoryOptions): Lock {
  try {
    // The data folder (history/<instance>.jsonl.lock below it) names the path of an I/O failure.
    const root = path.dirname(path.dirname(file));
    return acquireLock(`${file}.lock`, { ttlMs: HISTORY_LOCK_TTL_MS, waitMs: options.lockWaitMs ?? HISTORY_LOCK_WAIT_MS, root, ...options.lock });
  } catch (error) {
    if (!(error instanceof LockBusyError)) throw error;
    throw new HistoryLockedError(error.holder);
  }
}

/**
 * The fence of a rewrite: `renew()` once HISTORY_RENEW_MS passed since the last renewal, and
 * always when `final` (just before the write that replaces the file). A lost lock throws
 * LockLostError, and the rewrite stops with the file as it was.
 */
function renewing(lock: Lock): (final: boolean) => void {
  let last = Date.now();
  return (final) => {
    if (!final && Date.now() - last < HISTORY_RENEW_MS) return;
    lock.renew();
    last = Date.now();
  };
}

/**
 * The scrub of one file, under its lock: every line rewritten piece by piece by scrubPiece behind
 * a marker line of the current scrub version. An append scrubs under its own lock first (B-024),
 * so no line is lost to the rename.
 */
function scrubFile(file: string, options: SweepOptions): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const lock = lockHistory(file, options);
  try {
    scrubLocked(file, options, lock);
  } finally {
    lock.release();
  }
}

/** The scrub of a file whose lock the caller holds; nothing when it needs none (isScrubbed), as when another process scrubbed it meanwhile. */
function scrubLocked(file: string, options: SweepOptions, lock: Lock): void {
  if (isScrubbed(file, options)) return;
  // A file this scrub marked before keeps its marker, as under `history purge --before`.
  const first = firstLine(file);
  const lineOptions: SweepOptions = isCurrentMarker(first) ? options : { ...options, remask: true };
  const written = rewriteFile(
    file,
    nextMarker(first, options.now ?? Date.now()),
    (line) => scrubFileLine(line, lineOptions),
    options.maxLine ?? MAX_LINE_BYTES,
    lock,
  );
  noteRewritten(file, written, options);
}

/** The most of the old layout's marker file that is read: this CLI writes it in under a hundred bytes (FIX-186: never a file parsed whole). */
const MAX_SWEPT_BYTES = 1024;

function sweptAlready(marker: string): boolean {
  let fd: number | undefined;
  try {
    fd = openToRead(marker);
    const head = Buffer.alloc(MAX_SWEPT_BYTES);
    const swept = JSON.parse(head.toString("utf8", 0, readSync(fd, head, 0, head.length, 0))) as { scrub?: unknown; mask?: unknown };
    // A newer scrub swept it for itself; this one, by the masking it names too (FIX-250).
    if (typeof swept.scrub !== "number" || swept.scrub < SCRUB_VERSION) return false;
    return swept.scrub > SCRUB_VERSION || (typeof swept.mask === "number" && swept.mask >= MASK_VERSION);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** A rewrite's temporary file, named as rewriteFile names it: its file's name, `.tmp-` and a process id. */
const LEFTOVER = /^(.*\.jsonl)\.tmp-\d+$/;

/**
 * Removes one temporary file an interrupted rewrite left (FIX-057), under its file's lock, which
 * the caller holds. It is lstat'ed first, and the entry alone is unlinked, only when it is a
 * regular file or a link (never what a link points to); anything else is reported and left, and
 * keeps no sweep from completing (FIX-186: no rewrite writes such an entry). False when a file or
 * a link is left; a failure goes to `warn` with its errno alone, and is tried again next time.
 */
function removeLeftover(entry: string, options: HistoryOptions): boolean {
  try {
    const stat = lstatSync(entry);
    if (!stat.isFile() && !stat.isSymbolicLink()) {
      options.warn?.(`${entry} is named like a history rewrite's temporary file but is neither a file nor a link: left alone`);
      return true;
    }
    unlinkSync(entry);
    return true;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return true;
    options.warn?.(`history file ${entry}, left by an interrupted rewrite, not removed yet (tried again next time): ${reason(error)}`);
    return false;
  }
}

/**
 * Removes the temporary files that interrupted rewrites left among a folder's `names` (FIX-057),
 * each under its file's lock, taken without waiting: a lock another process holds means a rewrite
 * that still runs owns its temporary file, which is left, silently, for next time. False when one
 * is left. With `quiet` an entry of that name that is neither a file nor a link, which the sweep
 * that marked the folder reported, is passed over without a word (FIX-186).
 */
function removeLeftovers(folder: string, names: string[], options: HistoryOptions, quiet = false): boolean {
  let complete = true;
  for (const name of names) {
    const file = LEFTOVER.exec(name)?.[1];
    if (file === undefined) continue;
    const entry = path.join(folder, name);
    if (quiet && isOther(entry)) continue;
    try {
      const lock = lockHistory(path.join(folder, file), { ...options, lockWaitMs: 0 });
      try {
        if (!removeLeftover(entry, options)) complete = false;
      } finally {
        lock.release();
      }
    } catch (error) {
      complete = false;
      if (!(error instanceof HistoryLockedError))
        options.warn?.(`history file ${entry}, left by an interrupted rewrite, not removed yet (tried again next time): ${reason(error)}`);
    }
  }
  return complete;
}

/** True when `entry` is there and is neither a file nor a link. */
function isOther(entry: string): boolean {
  try {
    const stat = lstatSync(entry);
    return !stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * FIX-186: the temporary files that appeared in the old layout's folder after its sweep was recorded (a rewrite there cut
 * short after another process's sweep listed the folder) are still removed, by every later sweep, which reads no file there.
 */
function removeLateLeftovers(folder: string, options: HistoryOptions): void {
  let names: string[];
  try {
    names = readdirSync(folder).sort();
  } catch {
    return; // the folder's own problem was reported by the sweep that marked it
  }
  removeLeftovers(folder, names, options, true);
}

/** Removes the temporary files that interrupted rewrites of `file` left, under its lock, which the caller holds (history purge; FIX-057). */
function removeOwnLeftovers(file: string, options: HistoryOptions): void {
  const folder = path.dirname(file);
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return; // the purge's own read or removal of the file reports the folder's problem
  }
  for (const name of names.sort()) if (LEFTOVER.exec(name)?.[1] === path.basename(file)) removeLeftover(path.join(folder, name), options);
}

/**
 * What an entry of the folder is when it is no regular file (FIX-058), which the sweep never rewrites: a read of a pipe or of
 * a link to a device may never end, and a rewrite would put a file in a link's place. Undefined for a file, and for
 * what is gone meanwhile.
 */
function notAFile(entry: string): string | undefined {
  try {
    const stat = lstatSync(entry);
    if (stat.isFile()) return undefined;
    return stat.isSymbolicLink() ? "a link" : stat.isDirectory() ? "a folder" : stat.isFIFO() ? "a pipe" : "a device or a socket";
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * Sweeps a folder: removes the temporary files interrupted rewrites left (FIX-057), then scrubs every `*.jsonl` that needs
 * it (isScrubbed), but for what is no regular file; false when one of either is left (it was reported).
 */
function sweepFolder(folder: string, options: SweepOptions, except: string | undefined, isHistoryFolder: boolean): boolean {
  let names: string[];
  try {
    names = readdirSync(folder).sort();
  } catch (error) {
    if (errorCode(error) === "ENOENT") return true;
    // The history folder's own problem shows in the read or write that follows.
    if (!isHistoryFolder) options.warn?.(`history folder ${folder} not scrubbed yet: ${reason(error)}`);
    return false;
  }
  let complete = removeLeftovers(folder, names, options);
  for (const name of names.filter((entry) => entry.endsWith(".jsonl"))) {
    const file = path.join(folder, name);
    if (file === except) continue;
    try {
      const kind = notAFile(file);
      // A link to a file that needs no scrub is no one's concern; nothing else that is no file is opened.
      if ((kind === undefined || (kind === "a link" && statSync(file).isFile())) && isScrubbed(file, options)) continue;
      if (kind !== undefined) throw new Error(`it is ${kind}, not a regular file`);
      scrubFile(file, options);
    } catch (error) {
      complete = false;
      options.warn?.(`history file ${file} not scrubbed yet (tried again next time): ${reason(error)}`);
    }
  }
  return complete;
}

/**
 * The sweep (B-252), before every history read or write. Each `*.jsonl` of the history folder
 * that needs it (isScrubbed) is scrubbed under its own lock:
 * a file written before B-252 and never again, one restored from a backup or copied in, one a
 * failed purge left behind, one an older scrub version marked (FIX-057), and one an older CLI
 * added lines to since (FIX-131). Otherwise it costs a read of a few hundred bytes per file and of
 * the lines added to it. Before that, the temporary files that interrupted rewrites left are
 * removed (FIX-057): a crash or a power loss in a rewrite leaves its temporary file, with what
 * that rewrite had written. The old layout's folder (`options.legacy`), which this version never
 * writes, is swept the same way until one sweep of it completes, recorded by a marker file in the
 * history folder that names the scrub version, so a new version sweeps it once more; after that,
 * each sweep still removes the temporary files that appear there (FIX-186). A file that
 * fails goes to `warn` and is tried again next time; `except` (a file about to be deleted) is not
 * scrubbed.
 */
export function sweepHistory(home: string, options: HistoryOptions = {}, except?: string): void {
  if (options.keyOf) {
    // One key look-up per host for the whole sweep, not one per line.
    const keyOf = options.keyOf;
    const keys = new Map<string, DerivedKey | undefined>();
    options = {
      ...options,
      keyOf: (host) => {
        if (!keys.has(host)) keys.set(host, keyOf(host));
        return keys.get(host);
      },
    };
  }
  const dir = path.join(home, "history");
  sweepFolder(dir, options, except, true);
  const legacy = options.legacy;
  if (!legacy || path.resolve(legacy) === path.resolve(dir)) return;
  const marker = path.join(dir, LEGACY_SWEPT_FILE);
  if (sweptAlready(marker)) {
    removeLateLeftovers(legacy, options);
    return;
  }
  if (!sweepFolder(legacy, { ...options, oldLayout: true }, undefined, false) || !existsSync(dir)) return;
  try {
    const fd = openSync(marker, O_WRONLY | O_CREAT | O_TRUNC | NONBLOCK, 0o600);
    try {
      writeFileSync(fd, `${JSON.stringify({ scrub: SCRUB_VERSION, mask: MASK_VERSION, at: new Date(options.now ?? Date.now()).toISOString() })}\n`);
    } finally {
      closeSync(fd);
    }
  } catch {
    /* the next sweep looks again; every file it scrubbed carries its own marker */
  }
}

/** Errno codes of a folder fsync that mean the platform cannot (not a failure of the write), as src/fs/atomic.ts has them. */
const FOLDER_FSYNC_UNSUPPORTED = new Set(["EINVAL", "EPERM", "EISDIR", "EACCES", "ENOTSUP", "EBADF"]);

/** Opens a history file to append to it, created 0600 when missing: its descriptor, and whether this call created it. */
function openToAppend(fs: HistoryFs, file: string): { fd: number; created: boolean } {
  for (let attempt = 0; ; attempt++) {
    try {
      return { fd: fs.openSync(file, O_RDWR | O_APPEND | O_CREAT | O_EXCL, 0o600), created: true };
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
    }
    try {
      return { fd: fs.openSync(file, O_RDWR | O_APPEND | NONBLOCK), created: false };
    } catch (error) {
      // Removed between the two opens (by a person: every ai-4-snow writer holds the lock): create it again.
      if (errorCode(error) !== "ENOENT" || attempt >= 4) throw error;
    }
  }
}

/**
 * The line with the secrets of its free text masked (B-276): the kept script (and `scriptMasked`
 * says so, with the masking's version), read as code by B-250's masker (FIX-002), and text that does not parse the
 * stricter way (FIX-118: of such a script that names a secret only the outline stays); every other member as
 * `history show` reads it (src/history-view.ts maskStored, FIX-250, FIX-272), so the disk holds what it prints: a
 * person's own text (the reason, the ticket, the waiver, a suppression's reason, a flag's text, at any depth) by the
 * shape of its runs, whatever names stand around them (FIX-157), the outcome's message and failure and a blocked
 * line's message too, and the whole value of a member whose name names a secret. Ids, hashes, times and codes keep
 * their text.
 */
export function maskLine(line: HistoryLine): HistoryLine {
  if (line.kind === "started") {
    const { script, reason, ticket, ticketWaiver, ...rest } = line;
    const stored = maskStored({ ...rest, reason, ticket, ...(ticketWaiver !== undefined ? { ticketWaiver } : {}) });
    return {
      ...(stored as Omit<StartedEntry, "script">),
      ...(script !== undefined ? { script: maskScript(script, line.scriptMasked === true).value, scriptMasked: true as const } : {}),
      // The version that read the script as it was sent: a line masked before keeps its own (FIX-119).
      ...(script !== undefined && line.scriptMasked !== true ? { maskVersion: MASK_VERSION } : {}),
    };
  }
  return maskStored(line as unknown as Record<string, unknown>) as unknown as HistoryLine;
}

/**
 * Appends one line and flushes it to disk (B-024), after a newline when the file's last byte is
 * not one (an editor saved the file without it, or an append was cut short), so the line is not
 * glued onto the one before it (FIX-022). Only that byte is read, through the descriptor the line
 * is written to; an empty or new file gets none. The caller holds the file's lock, so no other
 * append comes between that read and the write. Returns whether this call created the file, and
 * its size before the write and after it.
 */
function appendLine(fs: HistoryFs, file: string, line: object, maxLine?: number): { created: boolean; before: number; after: number } {
  const { fd, created } = openToAppend(fs, file);
  let before: number;
  let after: number;
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw Object.assign(new Error("not a file"), { code: "EISDIR" });
    const last = Buffer.alloc(1);
    const ended = stat.size === 0 || (fs.readSync(fd, last, 0, 1, stat.size - 1) === 1 && last[0] === 0x0a);
    const data = Buffer.from(`${ended ? "" : "\n"}${lineText(JSON.stringify(line), maxLine)}\n`, "utf8");
    [before, after] = [stat.size, stat.size + data.length];
    writeAll(fd, data, fs);
    if (process.platform !== "win32") fchmodSync(fd, 0o600);
    fs.fsyncSync(fd);
  } catch (error) {
    try {
      fs.closeSync(fd);
    } catch {
      /* the first failure is the one to report */
    }
    throw error;
  }
  fs.closeSync(fd);
  return { created, before, after };
}

/** Flushes a folder's entries to disk once a file or folder was created in it (B-024); not on Windows, nor where the file system cannot. */
function fsyncFolder(fs: HistoryFs, dir: string): void {
  if (process.platform === "win32") return;
  let fd: number;
  try {
    fd = fs.openSync(dir, O_RDONLY);
  } catch (error) {
    if (FOLDER_FSYNC_UNSUPPORTED.has(String(errorCode(error)))) return;
    throw error;
  }
  try {
    fs.fsyncSync(fd);
  } catch (error) {
    if (!FOLDER_FSYNC_UNSUPPORTED.has(String(errorCode(error)))) throw error;
  } finally {
    fs.closeSync(fd);
  }
}

/** The folders a recursive mkdir created, from `dir` up to `first`, the first one it created. */
function createdFolders(first: string, dir: string): string[] {
  const folders: string[] = [];
  for (let folder = dir; ; folder = path.dirname(folder)) {
    folders.push(folder);
    if (folder === first || path.dirname(folder) === folder) return folders;
  }
}

/**
 * The durable append every history line goes through (B-024). The line is written under the
 * file's lock, taken for the append alone (a file not scrubbed yet is scrubbed under it first),
 * and flushed to disk before the lock is given up; when the append created the file, or a folder
 * on the way to it, the folder that holds it is flushed too, where the platform allows. Any
 * failure throws: an I/O error (its errno in `code`), HistoryLockedError (the lock still held
 * after the wait), or LockLostError (the lock was lost before the line was flushed, so a rewrite
 * may have replaced the file without it).
 */
function appendDurably(file: string, line: HistoryLine, options: HistoryOptions): void {
  appendUnderLock(file, line, options, true);
}

/**
 * FIX-173: the same durable append for a file that is not a run journal (the story journal, B-907):
 * the folder (0700), the file's lock taken for the append alone, a newline first where the file
 * lacks one, the mode 0600, the flush, and `held()` checked after it. The file is never scrubbed by
 * the history's rules, and nothing is noted in the history's cache of clean files; the caller masks
 * the line it passes, and a line over `options.maxLine` is cut as a history line is. Throws as
 * `appendDurably` does, `LockLostError` included.
 */
export function appendDurableLine(file: string, line: object, options: HistoryOptions = {}): void {
  appendUnderLock(file, line, options, false);
}

function appendUnderLock(file: string, line: object, options: HistoryOptions, scrub: boolean): void {
  const fs = options.fs ?? NODE_FS;
  const dir = path.dirname(file);
  const first = fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = lockHistory(file, options);
  let created = false;
  try {
    if (scrub && !isScrubbed(file, options)) {
      created = !existsSync(file);
      scrubLocked(file, options, lock);
    }
    const appended = appendLine(fs, file, line, options.maxLine);
    if (appended.created) created = true;
    // Still this append's lock: no rewrite started before the line was on disk, so the next one keeps it.
    if (!lock.held()) throw new LockLostError(lock.file, lock.epoch);
    if (scrub) noteAppended(file, appended.before, appended.after, options);
  } finally {
    lock.release();
  }
  const folders = first === undefined ? [] : createdFolders(path.resolve(first), path.resolve(dir)).map((folder) => path.dirname(folder));
  for (const folder of created ? [dir, ...folders] : folders) fsyncFolder(fs, folder);
}

/** B-038: what `history show` and `list` say of a generated script's text. */
export const GENERATED_NOTE = "text not kept: generated from the story's change set";

/**
 * B-038: a generator of a script the CLI posts itself. Its input is the POST's parameters, an
 * object, and `generate` makes the script's body: a fixed text that reads its values from
 * `A4S.params` and never splices one in (OD-53 I4-U20, B-967): the same body for every value.
 * The caller posts the body wrapped with the run's own nonce and trailer and the input as its
 * parameters (protocol.ts `wrapScript(body, nonce, params, trailer)`, `params` as `generatedLine`
 * returns them). `generate` is pure (no clock, nonce, run id or file), so `regenerate` gives the
 * same body from the same input. The line's `scriptHmac` binds the body, as a `run` line's binds the
 * script before its wrap, and its `inputHmac` binds the values. A generator for an evidence POST is
 * named after that POST (`preview`, `apply`, `check`, `history-resolve`). test/history-gen.test.js
 * holds every registered generator to a fixed body under a changed value, and each evidence POST's to
 * the body its template posts.
 */
export interface ScriptGenerator {
  /** Lower-case words joined by "-". */
  readonly name: string;
  /** A positive integer; a changed text for the same input is a new version, and the old one stays registered while lines name it. */
  readonly version: number;
  readonly generate: (input: unknown) => string;
  /** A golden input (an object canon.v1 takes, kept as a frozen copy): the round-trip test regenerates every registered generator from it. */
  readonly sample: unknown;
}

const GENERATOR_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
/** A story's id as `story new` takes it (src/story/cli), and a step's id in the same form. */
const STORY_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** protocol.ts `nonceTag`: 16 hex digits. */
const NONCE_TAG = /^[0-9a-f]{16}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
/** The codes a generated script's finished line keeps of its outcome (runner.ts): closed sets, never free text. */
const OUTCOME_CODES: { readonly [name in "ran" | "failure" | "cancel"]: ReadonlySet<string> } = {
  ran: new Set<Ran>(["no", "yes", "unknown"]),
  failure: new Set<FailureKind>([
    "auth",
    "instance",
    "csrf",
    "transport",
    "timeout",
    "script",
    "unknown",
    "interrupted",
    "precondition",
    "stopped",
    "budget",
    "never",
    "frame",
  ]),
  cancel: new Set<CancelState>(["requested", "failed"]),
};
const SYS_ID = /^[0-9a-f]{32}$/;
const generators = new Map<string, ScriptGenerator>();
const generatorKey = (name: string, version: number): string => `${name}@${version}`;

function isGeneratedBy(value: unknown): value is GeneratedBy {
  return (
    isRecord(value) && typeof value.name === "string" && GENERATOR_NAME.test(value.name) && Number.isSafeInteger(value.version) && (value.version as number) > 0
  );
}

function isStoryStep(value: unknown): value is StoryStep {
  const isId = (id: unknown): boolean => typeof id === "string" && STORY_ID.test(id);
  return isRecord(value) && isId(value.id) && isId(value.step);
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") for (const member of Object.values(value)) deepFreeze(member);
  return Object.freeze(value);
}

/** Registers a generator, once per name and version (B-038); a bad name or version, a sample canon.v1 refuses, or a second registration throws. */
export function registerGenerator(generator: ScriptGenerator): void {
  if (!isGeneratedBy(generator) || typeof generator.generate !== "function")
    throw new TypeError(`history: a generator needs a name of lower-case words joined by "-", a positive integer version and a generate function`);
  const key = generatorKey(generator.name, generator.version);
  if (generators.has(key)) throw new Error(`history: generator ${generator.name} v${generator.version} is registered twice`);
  const sample: unknown = deepFreeze(canonicalParams(generator.sample));
  generators.set(key, Object.freeze({ name: generator.name, version: generator.version, generate: generator.generate, sample }));
}

/** The registered generators, in the order they registered. */
export function scriptGenerators(): readonly ScriptGenerator[] {
  return [...generators.values()];
}

/**
 * The input as the generator and the POST's parameters take it: the value its canonical JSON (canon.v1;
 * anything else throws InputError) reads back as, which must be an object.
 */
function canonicalParams(input: unknown): Record<string, unknown> {
  const params: unknown = JSON.parse(canon(input));
  if (!isRecord(params)) throw new TypeError("history: a generator's input is an object (the POST's parameters)");
  return params;
}

/**
 * B-038: the body the generator `name` at `version` makes of `input`, an object canon.v1 takes; the
 * generator gets the value its canonical JSON reads back as, so two inputs with one canonical form
 * give one body. An unknown generator throws.
 */
export function regenerate(name: string, version: number, input: unknown): string {
  const generator = generators.get(generatorKey(name, version));
  if (!generator) throw new Error(`history: no generator ${name} v${version} is registered`);
  const text: unknown = generator.generate(canonicalParams(input));
  if (typeof text !== "string") throw new TypeError(`history: generator ${name} v${version} returned no text`);
  return text;
}

/**
 * The text a generated line's `inputHmac` is an HMAC of: the domain `ai4snow/generated-input/v1`, the
 * generator `{name, version}` and the input, each canonical on a line of its own (canonical JSON holds
 * no raw newline), so the input nests no deeper than `regenerate` allows.
 */
export function generatedInputText(generator: GeneratedBy, input: unknown): string {
  return `${signedText("generated-input", { name: generator.name, version: generator.version })}\n${canon(input)}`;
}

/** What a generated script's started line takes besides its generator and its input (B-038). */
export interface GeneratedRun {
  id: string;
  at: string;
  instance: string;
  host: string;
  user: string;
  cliVersion: string;
  /** Each id in the form `story new` takes: lower-case letters, digits, "_" and "-", at most 64. */
  story: StoryStep;
  /** The instance key's history key (keys.ts); without one the line keeps no fingerprint, as every line (B-239). */
  key: DerivedKey | undefined;
  reason?: string | null;
  ticket?: string | null;
  /** protocol.ts `nonceTag` of the nonce the POST is wrapped with: 16 hex digits. */
  nonceTag?: string;
  /** FIX-170: the SHA-256 of the whole text the POST carries, 64 hex digits; the caller of a write always gives it. */
  postedSha256?: string;
}

/**
 * B-038: the started line of a script the CLI generates, the script's body (`regenerate`'s) and the
 * parameters (the canonical input) for the caller to post as
 * `wrapScript(script, runNonce, params, trailer)`. The line's `scriptHmac` is always of that body
 * and its `inputHmac` of those parameters. The line keeps `generated`, `story`, `scriptHmac` and
 * `inputHmac` and no flags, and never the body or any value of the input. Of the members it takes
 * from `run`, the story and step ids, the run id, the time, the nonce tag and the posted text's hash are held to their fixed
 * forms; the profile's instance, host and user and the CLI version are kept as every line keeps
 * them, and the person's `reason` and `ticket` are masked as on every line (B-276). A story POST
 * writes it (appendHistory) before it posts, and its finished line through `generatedFinishedLine`.
 */
export function generatedLine(
  generator: GeneratedBy,
  input: unknown,
  run: GeneratedRun,
): { line: StartedEntry; script: string; params: Record<string, unknown> } {
  if (!isGeneratedBy(generator)) throw new TypeError("history: a generated line names its generator by name and positive integer version");
  if (!isStoryStep(run.story)) throw new TypeError("history: a generated line names its story and step, each in the form story new takes");
  if (run.nonceTag !== undefined && !NONCE_TAG.test(run.nonceTag)) throw new TypeError("history: a nonce tag is 16 hex digits");
  if (run.postedSha256 !== undefined && !SHA256_HEX.test(run.postedSha256)) throw new TypeError("history: the hash of a posted text is 64 hex digits");
  if (!RUN_ID.test(run.id) || !isIsoTime(run.at)) throw new TypeError("history: a generated line's id is a run id and its time an ISO instant");
  const script = regenerate(generator.name, generator.version, input);
  const { key } = run;
  const line: StartedEntry = {
    v: HISTORY_VERSION,
    kind: "started",
    id: run.id,
    at: run.at,
    command: "story",
    instance: run.instance,
    host: run.host,
    user: run.user,
    cliVersion: run.cliVersion,
    flags: {},
    reason: run.reason ?? null,
    ticket: run.ticket ?? null,
    ...(key ? { inputHmac: keyedFingerprint(key, generatedInputText(generator, input)) } : {}),
    ...(run.nonceTag !== undefined ? { nonceTag: run.nonceTag } : {}),
    ...(run.postedSha256 !== undefined ? { posted: { sha256: run.postedSha256 } } : {}),
    ...(key ? { scriptHmac: keyedFingerprint(key, script) } : {}),
    generated: { name: generator.name, version: generator.version },
    story: { id: run.story.id, step: run.story.step },
  };
  return { line, script, params: canonicalParams(input) };
}

/** What a generated script's finished line keeps of its outcome: codes only (B-038). */
export interface GeneratedOutcome {
  ok: boolean;
  ran?: Ran;
  failure?: FailureKind;
  cancel?: CancelState;
}

/**
 * B-038: the finished line of a generated script. It keeps the outcome's codes (`ok`, `ran`,
 * `failure`, `cancel`, each from runner.ts's closed set), the duration and the instance's history record id, and never a message: an
 * instance's error can quote the value a step wrote, so the instance's text stays in its own
 * execution history and the story's report, never in the journal. A code that is not one throws.
 */
export function generatedFinishedLine(
  id: string,
  at: string,
  outcome: GeneratedOutcome,
  extra: { durationMs?: number; historyId?: string } = {},
): FinishedEntry {
  if (!RUN_ID.test(id) || !isIsoTime(at)) throw new TypeError("history: a generated line's id is a run id and its time an ISO instant");
  if (typeof outcome.ok !== "boolean") throw new TypeError("history: an outcome says ok");
  const kept: Outcome = { ok: outcome.ok };
  for (const name of ["ran", "failure", "cancel"] as const) {
    const code = outcome[name];
    if (code === undefined) continue;
    if (typeof code !== "string" || !OUTCOME_CODES[name].has(code)) throw new TypeError(`history: the outcome's ${name} of a generated line is a code`);
    kept[name] = code;
  }
  const { durationMs, historyId } = extra;
  if (durationMs !== undefined && !(Number.isSafeInteger(durationMs) && durationMs >= 0)) throw new TypeError("history: a duration is whole milliseconds");
  if (historyId !== undefined && !SYS_ID.test(historyId)) throw new TypeError("history: a history id is a sys_id");
  return {
    v: HISTORY_VERSION,
    kind: "finished",
    id,
    at,
    outcome: kept,
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(historyId !== undefined ? { historyId } : {}),
  };
}

/**
 * Appends one line to the instance's history (after the sweep) through the durable append, its free
 * text masked first (B-276), and returns the file.
 */
export function appendHistory(instance: string, line: HistoryLine, home: string = dataHome(), options: HistoryOptions = {}): string {
  sweepHistory(home, options);
  const file = historyFile(instance, home);
  appendDurably(file, maskLine(line), options);
  return file;
}

function lineTime(line: unknown): number {
  const at = (line as { at?: unknown } | undefined)?.at;
  return typeof at === "string" ? Date.parse(at) : Number.NaN;
}

/**
 * FIX-161: a started line without the fingerprints that compare (`scriptHmac`, `inputHmac`, each file's `hmac`), as a line
 * written without a key has none, so every comparer reads them `unknown`. A copy; nothing on disk changes.
 */
function unknownFingerprints(started: StartedEntry): StartedEntry {
  const { scriptHmac: _script, inputHmac: _input, ...rest } = started;
  const flags = rest.flags as Record<string, unknown> | undefined;
  if (!isRecord(flags) || !Array.isArray(flags.files)) return rest as StartedEntry;
  const files = flags.files.map((file) =>
    isRecord(file) && "hmac" in file ? Object.fromEntries(Object.entries(file).filter(([name]) => name !== "hmac")) : file,
  );
  return { ...rest, flags: { ...flags, files } } as StartedEntry;
}

/** FIX-161: a v2 line's `scriptHmac` is the sweep's, made under the binding of its time; a line older than the binding, or with none to name, was never vouched for by it. */
function keyedAfterLine(line: StartedEntry, boundAt: HistoryOptions["boundAt"]): boolean {
  if (!boundAt || line.v !== 2 || typeof line.scriptHmac !== "string" || typeof line.host !== "string") return false;
  let bound: string | undefined;
  try {
    bound = boundAt(line.host);
  } catch {
    bound = undefined;
  }
  const bindingTime = bound === undefined ? Number.NaN : Date.parse(bound);
  const lineAt = Date.parse(line.at);
  return !(lineAt >= bindingTime);
}

/** Every run of an instance, oldest first, with started and finished lines merged; old lines scrubbed. */
export function readHistory(instance: string, home: string = dataHome(), options: HistoryOptions = {}): HistoryRecord[] {
  sweepHistory(home, options);
  const file = historyFile(instance, home);
  if (!existsSync(file)) return [];
  const lines: unknown[] = [];
  const maxPieces = options.maxPieces ?? MAX_LINE_PIECES;
  const fd = openToRead(file);
  try {
    for (const line of fileLines(fd, options.maxLine ?? MAX_LINE_BYTES)) {
      for (const piece of linePieces(line, maxPieces)) {
        const value = pieceValue(piece);
        // The marker and a dropped line (FIX-057) are no entry: skipped before the legacy numbering, so no legacy id moves;
        // nor is a line of a kind this CLI never wrote, which the scrub drops, and of the others only their kind's members are shown (FIX-186).
        const known = value === undefined || isMarker(value) || isDropped(value) ? undefined : knownLine(scrubLine(value, options.keyOf));
        if (known !== undefined) lines.push(known);
      }
    }
  } finally {
    closeSync(fd);
  }
  const records: HistoryRecord[] = [];
  const byId = new Map<string, HistoryRecord>();
  lines.forEach((line, index) => {
    const entry = line as Partial<HistoryLine> & { at?: string };
    if (!isLineVersion(entry.v)) {
      records.push({ id: `legacy-${index + 1}`, at: entry.at ?? "", command: "legacy", status: "legacy", legacy: line });
      return;
    }
    if (entry.kind === "started") {
      const started = keyedAfterLine(entry as StartedEntry, options.boundAt) ? unknownFingerprints(entry as StartedEntry) : (entry as StartedEntry);
      // Until a finished line arrives, nothing says whether the POST was sent: unknown.
      const record: HistoryRecord = {
        id: started.id,
        at: started.at,
        command: started.command,
        status: "incomplete",
        ran: "unknown",
        ...(started.scriptHmac ? { scriptHmac: started.scriptHmac } : {}),
        // B-038: a generated script's line (command story, no script) keeps no text; the record names its generator only from well-formed members.
        ...(started.command === "story" && !("script" in started) && isGeneratedBy(started.generated)
          ? {
              generated: { name: started.generated.name, version: started.generated.version },
              ...(isStoryStep(started.story) ? { story: { id: started.story.id, step: started.story.step } } : {}),
              note: GENERATED_NOTE,
            }
          : {}),
        started,
      };
      byId.set(started.id, record);
      records.push(record);
    } else if (entry.kind === "finished") {
      const finished = entry as FinishedEntry;
      const record = byId.get(finished.id);
      if (!record) return;
      // An oversized line may have lost its outcome (B-252): the run then reads as unknown.
      const outcome: Partial<Outcome> = finished.outcome ?? {};
      record.status = "finished";
      record.finished = finished;
      if (isRecord(finished.staleIdentity) && record.started) {
        record.started = unknownFingerprints(record.started);
        delete record.scriptHmac;
      }
      if (outcome.ok !== undefined) record.ok = outcome.ok;
      if (outcome.failure) record.failure = outcome.failure;
      if (outcome.ran) record.ran = outcome.ran;
      else if (finished.outcome) delete record.ran;
      if (finished.durationMs !== undefined) record.durationMs = finished.durationMs;
    } else if (entry.kind === "blocked") {
      const blocked = entry as BlockedEntry;
      records.push({
        id: blocked.id,
        at: blocked.at,
        command: blocked.command,
        status: "blocked",
        decision: "blocked",
        ok: false,
        failure: blocked.failure,
        ran: "no",
        blocked,
      });
    } else if (entry.kind === "class") {
      const change = entry as ClassEntry;
      records.push({ id: change.id, at: change.at, command: "class", status: "finished", ok: true, ran: "no", class: change });
    }
  });
  return records;
}

/** Entries of a file, counted from its raw bytes: non-blank lines other than the marker (a dropped line counts, as the part it stands for did). No line is built. */
function countEntries(file: string): number {
  const fd = openToRead(file);
  try {
    const chunk = Buffer.alloc(CHUNK_BYTES);
    let count = 0;
    let blank = true;
    for (let position = 0; ;) {
      const read = readSync(fd, chunk, 0, CHUNK_BYTES, position);
      if (read === 0) break;
      for (let i = 0; i < read; i++) {
        const byte = chunk[i];
        if (byte === 0x0a) {
          if (!blank) count++;
          blank = true;
        } else if (byte !== 0x20 && byte !== 0x09 && byte !== 0x0d) {
          blank = false;
        }
      }
      position += read;
    }
    if (!blank) count++;
    return count - (isMarker(parseOne(firstLine(file))) ? 1 : 0);
  } finally {
    closeSync(fd);
  }
}

/**
 * Removes the instance's history, under the file's lock: all of it (the file is deleted after
 * its entries are counted from the raw bytes, so no size or line length stops it), or only the
 * runs started before `before` (the rest is streamed into a rewrite scrubbed as the sweep scrubs,
 * each piece judged by the time of what it becomes: a dropped line by its own, and one without a
 * time stays until a whole purge). Either way the temporary files interrupted rewrites of the
 * file left are removed first, under the same lock (FIX-057). Returns counts of entries; HistoryBusyError, with every
 * entry still there, when another process holds the lock after the wait or takes it over before the write (FIX-076).
 */
export function purgeHistory(instance: string, home: string = dataHome(), before?: number, options: HistoryOptions = {}): { removed: number; kept: number } {
  try {
    return purgeLocked(instance, home, before, options);
  } catch (error) {
    if (error instanceof HistoryLockedError || error instanceof LockLostError) throw new HistoryBusyError(error.holder);
    throw error;
  }
}

function purgeLocked(instance: string, home: string, before: number | undefined, options: HistoryOptions): { removed: number; kept: number } {
  const file = historyFile(instance, home);
  sweepHistory(home, options, before === undefined ? file : undefined);
  if (!existsSync(file)) {
    if (before === undefined) removeCleanNote(file);
    return { removed: 0, kept: 0 };
  }
  const lock = lockHistory(file, options);
  try {
    removeOwnLeftovers(file, options);
    // Another purge removed the file while this one waited for the lock.
    if (!existsSync(file)) return { removed: 0, kept: 0 };
    if (before === undefined) {
      const removed = countEntries(file);
      lock.renew();
      retryFs(() => rmSync(file, { force: true }));
      CLEAN.delete(file);
      removeCleanNote(file);
      return { removed, kept: 0 };
    }
    const first = firstLine(file);
    const lineOptions: SweepOptions = isCurrentMarker(first) ? options : { ...options, remask: true };
    let removed = 0;
    let kept = 0;
    const written = rewriteFile(
      file,
      nextMarker(first, options.now ?? Date.now()),
      // Each piece of a glued line by its own time (FIX-022).
      (line) =>
        scrubFileLine(line, lineOptions, (value) => {
          if (lineTime(value) < before) {
            removed++;
            return false;
          }
          kept++;
          return true;
        }),
      options.maxLine ?? MAX_LINE_BYTES,
      lock,
    );
    // What a newer version marked stays its own to judge.
    if (!isNewerMarker(first)) noteRewritten(file, written, options);
    return { removed, kept };
  } finally {
    lock.release();
  }
}
