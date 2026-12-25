// One holder at a time (B-022, LOCK-V2): the lock of an instance's knowledge build and of each
// history file's rewrite, and a retry wrapper for file operations that Windows refuses while
// another process (antivirus, indexer, an agent's grep) holds a handle.
//
// The lock is a file created with O_EXCL ("wx") holding {pid, host, startedAt, expiresAt, epoch,
// token}, and the `purpose` of a holder that names one (FIX-054), which its claim names too.
// Beside it, `<lock>.e<n>` claims epoch n: a contender that read epoch n first creates the
// claim of n + 1 with O_EXCL, so one contender acts per epoch, and one acting on a stale reading
// finds the claim taken and reads again. Only the claimant takes a stale holder over (past its
// expiresAt, or its process gone on this host): it renames the lock to a unique name
// (`<lock>.s<n+1>-<hex>`), checks that the renamed file is the holder it judged stale (else it puts
// it back and gives up), and creates the lock with O_EXCL. The lock is never unlinked and then
// created, and never renamed without the claim. A release renames the lock to `<lock>.r<n>`, the
// mark that epoch n is done; a claimant that gives up writes that mark too, and a claim whose
// process is gone (or that is older than CLAIM_TTL_MS) is passed over by claiming the next epoch.
// The claims keep the epoch across releases; each claimant removes the claims, marks and renamed
// holders older than the newest KEEP_EPOCHS epochs, so the files beside a lock stay bounded.
//
// The TTL is the operation's deadline plus LOCK_GRACE_MS. A long holder renews it (renew()) and
// checks held(), its token and epoch, before each write it fences; one that lost the lock gets a
// LockLostError. Portable: no symlinks, no advisory locks, process.kill(pid, 0) only. Epochs are
// strictly increasing while the file system keeps its entries: the claims are not fsynced, so an
// OS crash can lose the newest ones (every holder is gone then; the random token tells holders
// apart, never the epoch alone).

import { randomBytes } from "node:crypto";
import * as nodeFsModule from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { errnoCode, toLocalIoError } from "./fs/errors.js";
import { NOFOLLOW, type FsOps } from "./fs/ops.js";

/** Added to an operation's deadline to make the TTL of the lock it holds (B-022). */
export const LOCK_GRACE_MS = 60_000;
/** The epochs whose claims and marks stay beside a lock; older ones are removed by the next claimant. */
export const KEEP_EPOCHS = 8;
/** A lock file written before B-022 has no expiresAt: it expires this long after its startedAt, as it did then. */
const LEGACY_STALE_MS = 2 * 60 * 60_000;
/** A lock or claim file that cannot be parsed is being written right now, unless it is older than this. */
const UNREADABLE_GRACE_MS = 10_000;
/** A claim that has no holder yet is in progress at most this long, unless its process is gone. */
const CLAIM_TTL_MS = LOCK_GRACE_MS;
/** Lock, claim and mark files hold a few hundred bytes: no more is read, and a larger file is not one of them. */
const MAX_FILE_BYTES = 4096;
/** The largest epoch (15 digits, a safe integer): a claim beyond it fails closed. */
const MAX_EPOCH = 999_999_999_999_999;
/** Attempts in a row after another contender acted, before the lock counts as busy for this round. */
const IMMEDIATE_TRIES = 4;
const DEFAULT_POLL_MS = 20;

const { O_RDONLY, O_RDWR, O_WRONLY, O_CREAT, O_EXCL } = nodeFsModule.constants;
/** Opening a FIFO never blocks with it; Windows has no FIFOs in the file system. */
const NONBLOCK: number = nodeFsModule.constants.O_NONBLOCK ?? 0;

/** A holder of a lock, as its file names it. expiresAt and epoch are absent in a lock written before B-022. */
export interface LockInfo {
  pid: number;
  host: string;
  startedAt: string;
  expiresAt?: string;
  epoch?: number;
  /** What the holder holds it for (FIX-054), such as the knowledge lock's `discover`, `purge` or `class`; absent in a lock written before, or by a holder that names none. */
  purpose?: string;
}

/** A purpose as a holder's record may name it: a short lower-case word, so a message never prints planted text (FIX-076). */
const PURPOSE = /^[a-z][a-z-]{0,31}$/;

export interface Lock {
  file: string;
  /** This holder; expiresAt moves with each renew(). */
  info: LockInfo & { expiresAt: string; epoch: number };
  /** The epoch of this holder: one more than the last one's, or more when a claim in between was given up or passed over. */
  epoch: number;
  /** The stale holder this lock replaced, when it took one over. */
  tookOver?: LockInfo;
  /** True while the lock file holds this holder's token and epoch and its TTL has not passed; never throws. */
  held(): boolean;
  /** Checks held() and moves expiresAt to now plus the TTL; LockLostError when the lock is no longer this holder's. */
  renew(): void;
  /** Gives the lock up (renamed to the mark of its epoch) if it is still held; never throws. */
  release(): void;
}

/**
 * What a holder's lock file says in the form this CLI writes: the file may hold anything, and messages print it, so
 * a field of any other form is left out (FIX-076).
 */
export function namedHolder(holder: LockInfo | undefined): { pid?: number; host?: string; startedAt?: string; purpose?: string } {
  if (!holder) return {};
  const { pid, host, startedAt, purpose } = holder;
  const at = typeof startedAt === "string" ? Date.parse(startedAt) : NaN;
  return {
    ...(Number.isSafeInteger(pid) && pid > 0 ? { pid } : {}),
    ...(typeof host === "string" && /^[a-z0-9][a-z0-9._-]{0,252}$/i.test(host) ? { host } : {}),
    ...(!Number.isNaN(at) && new Date(at).toISOString() === startedAt ? { startedAt } : {}),
    ...(typeof purpose === "string" && PURPOSE.test(purpose) ? { purpose } : {}),
  };
}

/** "process 12 on host", as far as the lock file names them. */
export function processText(holder: LockInfo): string {
  const { pid, host } = namedHolder(holder);
  return `${pid === undefined ? "another process" : `process ${pid}`}${host === undefined ? "" : ` on ${host}`}`;
}

/** " started <time> (process 12 on host)" of a holder whose lock was taken over, as far as the lock file says. */
export function takenOverText(holder: LockInfo): string {
  const { startedAt } = namedHolder(holder);
  return `${startedAt ? ` started ${startedAt}` : ""} (${processText(holder)})`;
}

export class LockBusyError extends Error {
  constructor(
    readonly file: string,
    readonly holder: LockInfo,
  ) {
    const { startedAt } = namedHolder(holder);
    super(`locked${startedAt ? ` since ${startedAt}` : ""} by ${processText(holder)}`);
    this.name = "LockBusyError";
  }
}

/** A holder whose lock expired or was taken over: it stops before the write it fences. */
export class LockLostError extends Error {
  constructor(
    readonly file: string,
    readonly epoch: number,
    /** The holder that has the lock now, when another one does. */
    readonly holder?: LockInfo,
  ) {
    const { startedAt } = namedHolder(holder);
    super(
      holder
        ? `the lock of epoch ${epoch} was taken over by ${processText(holder)}${startedAt ? `, started ${startedAt}` : ""}`
        : `the lock of epoch ${epoch} expired before it was renewed, or its file is gone`,
    );
    this.name = "LockLostError";
  }
}

/** The file calls of the lock: node:fs, or a test's stand-in that injects faults. */
export interface LockFs extends FsOps {
  readSync(fd: number, buffer: Uint8Array, offset: number, length: number, position: number): number;
  writeSync(fd: number, buffer: Uint8Array, offset: number, length: number, position?: number): number;
  ftruncateSync(fd: number, length: number): void;
  fstatSync(fd: number): { isFile(): boolean; size: number; mtimeMs: number; nlink: number; ino: number };
  readdirSync(dir: string): string[];
}

const nodeLockFs: LockFs = nodeFsModule;

/** What a contender judged before it claims the next epoch (the test hook's argument). */
export interface Judged {
  /** The newest epoch it read: it claims the one after. */
  epoch: number;
  /** True when a holder's file was there and stale; false when the lock was free. */
  stale: boolean;
  holder?: LockInfo;
}

export interface LockOptions {
  /** The TTL: the deadline of the operation the lock guards plus LOCK_GRACE_MS (the default is LOCK_GRACE_MS alone). */
  ttlMs?: number;
  /** How long to wait for another holder before LockBusyError (default 0: at once). */
  waitMs?: number;
  /** Which holders `waitMs` waits for (default: every one); any other is reported busy at once (FIX-054). */
  waitsFor?: (holder: LockInfo) => boolean;
  /** The pause between two tries while waiting, about this long (default 20 ms). */
  pollMs?: number;
  /** The data folder: an I/O failure (LocalIoError) names its path relative to it. */
  root?: string;
  /** What this holder holds the lock for (FIX-054), written in its record so a contender can say what holds it. */
  purpose?: string;
  /** Milliseconds since the epoch. */
  now?: () => number;
  pid?: number;
  host?: string;
  isAlive?: (pid: number) => boolean;
  sleep?: (ms: number) => void;
  fs?: LockFs;
  /**
   * Test hook (B-022, AC 4): called after the contender judged the lock free or its holder stale,
   * before it claims the next epoch. Only tests pass it; no environment variable or flag reaches it.
   */
  afterJudging?: (judged: Judged) => void;
}

/** True while a process with this pid exists (EPERM: it exists but belongs to another user). */
export function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: unknown }).code === "EPERM";
  }
}

/** The claim of `epoch` beside `lock`. */
export function claimFile(lock: string, epoch: number): string {
  return `${lock}.e${epoch}`;
}

/** The mark that `epoch` of `lock` is done: its holder released it, or its claimant gave up. */
export function markFile(lock: string, epoch: number): string {
  return `${lock}.r${epoch}`;
}

/** The unique name the claimant of `epoch` renames a stale holder to (`hex`: 16 hex digits). */
export function takeOverFile(lock: string, epoch: number, hex: string): string {
  return `${lock}.s${epoch}-${hex}`;
}

interface Context {
  file: string;
  dir: string;
  /** `<base name of the lock>.`: the prefix of the files beside it. */
  prefix: string;
  fs: LockFs;
  root: string | undefined;
  ttlMs: number;
  now: () => number;
  pid: number;
  host: string;
  isAlive: (pid: number) => boolean;
  afterJudging: ((judged: Judged) => void) | undefined;
  purpose: string | undefined;
}

/** A lock, claim or mark file as read: its first bytes, and from fstat its size, time and identity. */
interface Read {
  raw: string;
  size: number;
  mtimeMs: number;
  ino: number;
}

interface Holder extends LockInfo {
  token?: string;
}

interface Listing {
  claims: number[];
  marks: Set<number>;
  takenOver: Array<{ name: string; epoch: number }>;
  newest: number;
}

const errno = (code: string): Error => Object.assign(new Error(code), { code });
const iso = (ms: number): string => new Date(ms).toISOString();
const hex = (bytes: number): string => randomBytes(bytes).toString("hex");

/** A small regular file, opened without following a link and checked by fstat; undefined when it is absent. */
function readSmall(ctx: Context, file: string): Read | undefined {
  let fd: number;
  try {
    fd = retryFs(() => ctx.fs.openSync(file, O_RDONLY | NOFOLLOW | NONBLOCK));
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return undefined;
    throw error;
  }
  try {
    return readOpen(ctx.fs, fd);
  } finally {
    ctx.fs.closeSync(fd);
  }
}

/** Never a folder, a FIFO or a device, and never a file with another name (a hard link): none of them is a lock's. */
function readOpen(fs: LockFs, fd: number): Read {
  const stat = fs.fstatSync(fd);
  if (!stat.isFile()) throw errno("EISDIR");
  if (stat.nlink > 1) throw errno("EMLINK");
  const buffer = Buffer.alloc(MAX_FILE_BYTES);
  let length = 0;
  while (length < buffer.length) {
    const read = fs.readSync(fd, buffer, length, buffer.length - length, length);
    if (read === 0) break;
    length += read;
  }
  return { raw: buffer.toString("utf8", 0, length), size: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino };
}

function parseHolder(read: Read): Holder | undefined {
  if (read.size > MAX_FILE_BYTES) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(read.raw);
  } catch {
    return undefined;
  }
  if (!value || typeof value !== "object") return undefined;
  const { pid, host, startedAt, expiresAt, epoch, token, purpose } = value as Record<string, unknown>;
  if (typeof pid !== "number" || typeof host !== "string" || typeof startedAt !== "string") return undefined;
  return {
    pid,
    host,
    startedAt,
    ...(typeof expiresAt === "string" ? { expiresAt } : {}),
    ...(typeof epoch === "number" && Number.isSafeInteger(epoch) && epoch > 0 && epoch <= MAX_EPOCH ? { epoch } : {}),
    ...(typeof token === "string" ? { token } : {}),
    ...(typeof purpose === "string" && PURPOSE.test(purpose) ? { purpose } : {}),
  };
}

/** A holder as callers see it: never its token. */
function publicInfo({ token: _token, ...info }: Holder): LockInfo {
  return info;
}

/** An unreadable lock or claim, dated by its file. */
function unknownHolder(read: Read): LockInfo {
  return { pid: 0, host: "?", startedAt: iso(read.mtimeMs) };
}

/** The holder's expiry; a lock from before B-022 expires 2 hours after its start, as it did then. NaN when unreadable. */
function expiryOf(info: LockInfo): number {
  return info.expiresAt !== undefined ? Date.parse(info.expiresAt) : Date.parse(info.startedAt) + LEGACY_STALE_MS;
}

/** Past its expiresAt, or its process gone on this host; an unreadable lock once it is older than the grace. */
function isStale(ctx: Context, read: Read, holder: Holder | undefined): boolean {
  const now = ctx.now();
  if (!holder) return now - read.mtimeMs > UNREADABLE_GRACE_MS;
  if (!(now < expiryOf(holder))) return true;
  return holder.host === ctx.host && holder.pid !== ctx.pid && !ctx.isAlive(holder.pid);
}

const EPOCH = "([1-9][0-9]{0,14})";
const CLAIM = new RegExp(`^e${EPOCH}$`);
const MARK = new RegExp(`^r${EPOCH}$`);
const TAKEN_OVER = new RegExp(`^s${EPOCH}-[0-9a-f]{16}$`);

/** The claims, marks and renamed holders beside the lock. */
function list(ctx: Context): Listing {
  let names: string[];
  try {
    names = retryFs(() => ctx.fs.readdirSync(ctx.dir));
  } catch (error) {
    if (errnoCode(error) !== "ENOENT") throw error;
    names = [];
  }
  const listing: Listing = { claims: [], marks: new Set(), takenOver: [], newest: 0 };
  for (const name of names) {
    if (!name.startsWith(ctx.prefix)) continue;
    const rest = name.slice(ctx.prefix.length);
    let match = CLAIM.exec(rest);
    if (match) {
      const epoch = Number(match[1]);
      listing.claims.push(epoch);
      if (epoch > listing.newest) listing.newest = epoch;
    } else if ((match = MARK.exec(rest))) listing.marks.add(Number(match[1]));
    else if ((match = TAKEN_OVER.exec(rest))) listing.takenOver.push({ name, epoch: Number(match[1]) });
  }
  return listing;
}

/** The claimant of `epoch` while it may still act: its process alive (or on another host) and its claim younger than CLAIM_TTL_MS. */
function claimInProgress(ctx: Context, epoch: number): LockInfo | undefined {
  const read = readSmall(ctx, claimFile(ctx.file, epoch));
  if (!read) return undefined;
  const now = ctx.now();
  const claim = parseClaim(read);
  if (!claim) return now - read.mtimeMs > UNREADABLE_GRACE_MS ? undefined : unknownHolder(read);
  if (claim.host === ctx.host && claim.pid !== ctx.pid && !ctx.isAlive(claim.pid)) return undefined;
  return now - Date.parse(claim.startedAt) < CLAIM_TTL_MS ? claim : undefined;
}

function parseClaim(read: Read): LockInfo | undefined {
  if (read.size > MAX_FILE_BYTES) return undefined;
  try {
    const { pid, host, at, purpose } = JSON.parse(read.raw) as Record<string, unknown>;
    if (typeof pid !== "number" || typeof host !== "string" || typeof at !== "string") return undefined;
    return { pid, host, startedAt: at, ...(typeof purpose === "string" && PURPOSE.test(purpose) ? { purpose } : {}) };
  } catch {
    return undefined;
  }
}

/** Writes every byte of `data` from the file's start. */
function writeFrom0(fs: LockFs, fd: number, data: Uint8Array): void {
  for (let offset = 0; offset < data.length;) {
    const written = fs.writeSync(fd, data, offset, data.length - offset, offset);
    if (!(written > 0)) throw errno("EIO");
    offset += written;
  }
}

/** Creates `file` with O_EXCL (never through a link), mode 0600, holding `data`; false when it exists. */
function createExclusive(ctx: Context, file: string, data: string): boolean {
  let fd: number;
  try {
    fd = retryFs(() => ctx.fs.openSync(file, O_WRONLY | O_CREAT | O_EXCL | NOFOLLOW, 0o600));
  } catch (error) {
    if (errnoCode(error) === "EEXIST") return false;
    throw error;
  }
  try {
    writeFrom0(ctx.fs, fd, Buffer.from(data, "utf8"));
  } catch (error) {
    ctx.fs.closeSync(fd);
    // Our own file of a moment ago, never a holder's: nobody judges an unreadable file stale this soon.
    removeQuietly(ctx, file);
    throw error;
  }
  ctx.fs.closeSync(fd);
  return true;
}

function removeQuietly(ctx: Context, file: string): void {
  try {
    retryFs(() => ctx.fs.unlinkSync(file));
  } catch {
    /* best effort: the next claimant removes what stays */
  }
}

/** Renames `from` to `to`; false when `from` is gone. */
function renameIfThere(ctx: Context, from: string, to: string): boolean {
  try {
    retryFs(() => ctx.fs.renameSync(from, to));
    return true;
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return false;
    throw error;
  }
}

/** Marks `epoch` done, so nobody waits for its claimant; best effort. */
function markDone(ctx: Context, epoch: number): void {
  try {
    createExclusive(ctx, markFile(ctx.file, epoch), `${JSON.stringify({ pid: ctx.pid, host: ctx.host, at: iso(ctx.now()) })}\n`);
  } catch {
    /* a claim nobody marks is passed over once its process is gone or CLAIM_TTL_MS has passed */
  }
}

/**
 * Puts back a file renamed from the lock that was not the one judged (its whole content was read):
 * a copy is created with O_EXCL, so a lock created in the meantime stays; then the renamed file goes.
 */
function putBack(ctx: Context, moved: string, read: Read | undefined): void {
  if (!read || read.size > MAX_FILE_BYTES) return; // never a lock's: it stays under its unique name
  try {
    createExclusive(ctx, ctx.file, read.raw);
  } catch {
    /* the renamed file stays under its unique name */
    return;
  }
  removeQuietly(ctx, moved);
}

/** The same file as judged: its identity, size, time and bytes (a lock's random token makes its bytes unique). */
function sameFile(a: Read, b: Read): boolean {
  return a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.raw === b.raw;
}

/** Removes what lies more than KEEP_EPOCHS epochs below `epoch`: claims, marks and renamed holders. */
function cleanUp(ctx: Context, listing: Listing, epoch: number): void {
  const floor = epoch - KEEP_EPOCHS;
  for (const claim of listing.claims) if (claim <= floor) removeQuietly(ctx, claimFile(ctx.file, claim));
  for (const mark of listing.marks) if (mark <= floor) removeQuietly(ctx, markFile(ctx.file, mark));
  for (const { name, epoch: renamed } of listing.takenOver) if (renamed <= floor) removeQuietly(ctx, path.join(ctx.dir, name));
}

type Step = { lock: Lock } | { busy: LockInfo } | { again: true };

/** One try: the lock, its busy holder, or `again` when another contender acted meanwhile. */
function tryOnce(ctx: Context): Step {
  const current = readSmall(ctx, ctx.file);
  const holder = current ? parseHolder(current) : undefined;
  if (current && !isStale(ctx, current, holder)) return { busy: holder ? publicInfo(holder) : unknownHolder(current) };
  const before = list(ctx);
  // One view: the lock file read before the claims must still be there after them, else read again.
  const still = readSmall(ctx, ctx.file);
  if (current && still ? !sameFile(current, still) : current !== still) return { again: true };
  const newest = Math.max(before.newest, holder?.epoch ?? 0);
  // A claim newer than the holder, not marked done: its claimant may be creating the lock or taking it over.
  if (newest > 0 && holder?.epoch !== newest && !before.marks.has(newest)) {
    const claimant = claimInProgress(ctx, newest);
    if (claimant) return { busy: claimant };
  }
  ctx.afterJudging?.({ epoch: newest, stale: current !== undefined, ...(holder ? { holder: publicInfo(holder) } : {}) });
  const epoch = newest + 1;
  if (epoch > MAX_EPOCH) throw errno("EOVERFLOW");
  const claim = { pid: ctx.pid, host: ctx.host, at: iso(ctx.now()), ...(ctx.purpose ? { purpose: ctx.purpose } : {}) };
  if (!createExclusive(ctx, claimFile(ctx.file, epoch), `${JSON.stringify(claim)}\n`)) {
    return { again: true };
  }
  let after: Listing | undefined;
  let done = false;
  try {
    after = list(ctx);
    // A newer claim: this reading was stale (its epoch's claim had been cleaned up and was made again).
    if (after.newest > epoch) return { again: true };
    let tookOver: LockInfo | undefined;
    if (current) {
      const moved = takeOverFile(ctx.file, epoch, hex(8));
      if (renameIfThere(ctx, ctx.file, moved)) {
        const renamed = readSmall(ctx, moved);
        if (!renamed || !sameFile(renamed, current)) {
          putBack(ctx, moved, renamed);
          return { again: true };
        }
        removeQuietly(ctx, moved);
        tookOver = holder ? publicInfo(holder) : unknownHolder(current);
      }
    }
    const lock = createHolder(ctx, epoch, tookOver);
    if (!lock) return { again: true };
    done = true;
    return { lock };
  } finally {
    if (!done) markDone(ctx, epoch);
    if (after) cleanUp(ctx, after, epoch);
  }
}

/** Creates the lock file of `epoch` with O_EXCL; undefined when another file got there first. */
function createHolder(ctx: Context, epoch: number, tookOver: LockInfo | undefined): Lock | undefined {
  const startedAt = ctx.now();
  const token = hex(16);
  const info = {
    pid: ctx.pid,
    host: ctx.host,
    startedAt: iso(startedAt),
    expiresAt: iso(startedAt + ctx.ttlMs),
    epoch,
    ...(ctx.purpose ? { purpose: ctx.purpose } : {}),
  };
  const body = `${JSON.stringify({ ...info, token })}\n`;
  if (!createExclusive(ctx, ctx.file, body)) return undefined;
  return holding(ctx, info, token, body, tookOver);
}

/** The holder's side: held(), renew() and release() check the lock file's bytes, which only this holder writes. */
function holding(ctx: Context, info: Lock["info"], token: string, body: string, tookOver: LockInfo | undefined): Lock {
  let current = body;
  let expires = Date.parse(info.expiresAt);
  let released = false;
  const read = (): Read | undefined => {
    try {
      return readSmall(ctx, ctx.file);
    } catch {
      return undefined;
    }
  };
  const lost = (): LockLostError => {
    const now = read();
    const holder = now ? parseHolder(now) : undefined;
    return new LockLostError(ctx.file, info.epoch, holder && holder.token !== token ? publicInfo(holder) : undefined);
  };
  const held = (): boolean => !released && ctx.now() < expires && read()?.raw === current;
  return {
    file: ctx.file,
    info,
    epoch: info.epoch,
    ...(tookOver ? { tookOver } : {}),
    held,
    renew(): void {
      const now = ctx.now();
      if (released || !(now < expires)) throw lost();
      let fd: number;
      try {
        fd = retryFs(() => ctx.fs.openSync(ctx.file, O_RDWR | NOFOLLOW | NONBLOCK));
      } catch (error) {
        if (["ENOENT", "ELOOP", "EISDIR"].includes(errnoCode(error))) throw lost();
        throw toLocalIoError(error, "lock", ctx.file, ctx.root);
      }
      const nextExpires = now + ctx.ttlMs;
      const next = `${JSON.stringify({ ...info, expiresAt: iso(nextExpires), token })}\n`;
      try {
        let mine: Read;
        try {
          mine = readOpen(ctx.fs, fd);
        } catch {
          throw lost();
        }
        // The same fd writes, so a lock renamed away meanwhile gets the bytes, never the next holder's file.
        if (mine.raw !== current) throw lost();
        const bytes = Buffer.from(next, "utf8");
        writeFrom0(ctx.fs, fd, bytes);
        if (bytes.length < mine.size) ctx.fs.ftruncateSync(fd, bytes.length);
      } catch (error) {
        if (error instanceof LockLostError) throw error;
        throw toLocalIoError(error, "lock", ctx.file, ctx.root);
      } finally {
        ctx.fs.closeSync(fd);
      }
      if (read()?.raw !== next) throw lost();
      current = next;
      expires = nextExpires;
      info.expiresAt = iso(nextExpires);
    },
    release(): void {
      if (released) return;
      const wasHeld = held();
      released = true;
      if (!wasHeld) return; // expired or taken over: not this holder's to give up
      try {
        const mark = markFile(ctx.file, info.epoch);
        if (!renameIfThere(ctx, ctx.file, mark)) return;
        const moved = readSmall(ctx, mark);
        if (moved?.raw === current) return;
        // Another holder's file, renamed in the instant this one's TTL ran out: it goes back.
        putBack(ctx, mark, moved);
        markDone(ctx, info.epoch);
      } catch {
        /* never throws: the lock expires at its TTL */
      }
    },
  };
}

function contextOf(file: string, options: LockOptions): Context {
  return {
    file,
    dir: path.dirname(file),
    prefix: `${path.basename(file)}.`,
    fs: options.fs ?? nodeLockFs,
    root: options.root,
    ttlMs: options.ttlMs ?? LOCK_GRACE_MS,
    now: options.now ?? Date.now,
    pid: options.pid ?? process.pid,
    host: options.host ?? hostname(),
    isAlive: options.isAlive ?? processAlive,
    afterJudging: options.afterJudging,
    purpose: options.purpose !== undefined && PURPOSE.test(options.purpose) ? options.purpose : undefined,
  };
}

/**
 * Takes the lock, waiting up to `waitMs` for another holder, or throws LockBusyError with that
 * holder. A stale holder is taken over; the result names it so the caller can warn. A file at the
 * lock path that no lock writes (a link, a folder, a FIFO, a file with other hard links) is
 * refused with a LocalIoError, as is any I/O failure.
 */
export function acquireLock(file: string, options: LockOptions = {}): Lock {
  const ctx = contextOf(file, options);
  const { waitMs = 0, pollMs = DEFAULT_POLL_MS, sleep = sleepSync, waitsFor } = options;
  const guarded = <T>(step: () => T): T => {
    try {
      return step();
    } catch (error) {
      if (typeof (error as { code?: unknown } | null)?.code !== "string") throw error;
      throw toLocalIoError(error, "lock", file, ctx.root);
    }
  };
  guarded(() => nodeFsModule.mkdirSync(ctx.dir, { recursive: true, mode: 0o700 }));
  let waited = 0;
  for (;;) {
    let busy: LockInfo | undefined;
    for (let tries = 0; tries < IMMEDIATE_TRIES && !busy; tries++) {
      const step = guarded(() => tryOnce(ctx));
      if ("lock" in step) return step.lock;
      if ("busy" in step) busy = step.busy;
    }
    busy ??= { pid: 0, host: "?", startedAt: iso(ctx.now()) };
    if (waited >= waitMs || (waitsFor && !waitsFor(busy))) throw new LockBusyError(file, busy);
    const pause = Math.min(waitMs - waited, Math.max(1, Math.round(pollMs * (0.5 + Math.random()))));
    sleep(pause);
    waited += pause;
  }
}

/** Error codes Windows returns while another process holds a handle on the path. */
const TRANSIENT = new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"]);
const RETRY_BUDGET_MS = 10_000;

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export interface RetryOptions {
  platform?: NodeJS.Platform;
  sleep?: (ms: number) => void;
}

/**
 * Runs a synchronous file operation, retrying transient Windows errors with exponential
 * backoff (50 ms × 2^n, about 10 s in total), as graceful-fs does. Elsewhere it runs once.
 */
export function retryFs<T>(fn: () => T, options: RetryOptions = {}): T {
  const { platform = process.platform, sleep = sleepSync } = options;
  let waited = 0;
  for (let attempt = 0; ; attempt++) {
    try {
      return fn();
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      const delay = 50 * 2 ** attempt;
      if (platform !== "win32" || typeof code !== "string" || !TRANSIENT.has(code) || waited + delay > RETRY_BUDGET_MS) throw error;
      sleep(delay);
      waited += delay;
    }
  }
}

/** How long retryBriefly waits in all: a command meets it more than once. */
const BRIEF_BUDGET_MS = 1_000;

/** retryFs for a step a command must not wait 10 s for: after four waits (750 ms) the operation's own error is thrown. */
export function retryBriefly<T>(fn: () => T): T {
  let left = BRIEF_BUDGET_MS;
  let last: unknown;
  const attempt = (): T => {
    try {
      return fn();
    } catch (error) {
      last = error;
      throw error;
    }
  };
  const sleep = (ms: number): void => {
    if (ms > left) throw last;
    left -= ms;
    sleepSync(ms);
  };
  return retryFs(attempt, { sleep });
}

/**
 * Removes a temporary file of the caller's own, retried briefly on Windows. Never throws, so it cannot replace what the
 * caller returns or throws: false when the file is still there.
 */
export function removeTemp(file: string): boolean {
  try {
    retryBriefly(() => nodeFsModule.unlinkSync(file));
    return true;
  } catch (error) {
    return errnoCode(error) === "ENOENT";
  }
}
