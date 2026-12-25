// HISTORY-KEY-V2 (B-025; OD-31 C4, OD-08 as OD-56 I4-U19 amends it, OD-56 I4-Q23, OD-61 E1-B-303):
// one instance key for every store, fingerprint keys per instance with a salt `forget` destroys,
// and a key per story. A leaf: node built-ins, src/fs/, the lock's retries and the instance key only.
//
//   <config>/history.key                      the installation key (B-252): 32 random bytes in hex, 0600
//   <data>/state/<key>/keys.salt              the instance key's salt: 32 random bytes in hex, 0600
//   <data>/state/<key>/identity.json          the host and the instance_id first reported for the key
//   <data>/stories/<key>/<storyId>/story.key  a story's own key: 32 random bytes in hex, 0600
//
// `<key>` is OD-08's instanceKey of the profile's host, never the profile's name: profiles are
// aliases of it. A fingerprint key is HKDF-SHA256 of the installation key with the instance key's
// salt and the info `ai-4-snow <purpose> v2\0<key>`; a fingerprint is `<keyId>:<hex>`, the key id
// being 8 hex digits of the SHA-256 of the derived key. Two fingerprints under different key ids
// compare `unknown`, never `changed`, and so does any older fingerprint without a key id (B-252's
// per-profile HMACs: they are not migrated, and `forget` deletes them). Destroying the salt gives
// the instance a new key id, so nothing links its fingerprints before and after. No key, salt or
// derived key is ever printed, sent or written anywhere but its own file.
//
// The installation key, the salt and a story key are created whole or not at all: the bytes go to
// a temporary file (exclusive, never through a link), are flushed, and are hard-linked to the final
// name, which fails when another process created it first; both then read the one file. On a file
// system without hard links they are written to the final name itself, exclusively but not whole:
// a crash or a reader at that moment can meet a partial file, which reads as unusable. A secret file is read
// without following a link, only when it is a regular file with one link and the expected form;
// anything else leaves the fingerprint out, never a plain hash.
//
// Windows refuses to remove a file that another program has open (FIX-322). Each removal here is tried again for up to
// 750 ms; a temporary file that still stays (0600, in the same folder) fails no command by itself:
//   a second link of the secret file   the secret counts as unusable until a read, which tries first, removes the link
//   a file of its own                  the secret is used; the file holds a secret that lost the race and was never used or,
//                                      without hard links, a copy. No read removes it, as its maker may still be at work:
//                                      destroySalt, destroyStoryKey and the `forget` sweep (src/stores.ts) do, and for
//                                      the installation key only a person

import { createHash, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, linkSync, lstatSync, opendirSync, openSync, type Dir, readSync, unlinkSync } from "node:fs";
import path from "node:path";
import { fsyncDir, writeAll, writeFileAtomic } from "./fs/atomic.js";
import { mkdirPrivate } from "./fs/dirs.js";
import { errnoCode, relativePath } from "./fs/errors.js";
import { NOFOLLOW, nodeFs } from "./fs/ops.js";
import { instanceKey } from "./identity.js";
import { removeTemp, retryBriefly } from "./lock.js";

/** The installation key, in the config folder (B-252's name). */
export const INSTALL_KEY_FILE = "history.key";
/** Below the data folder: one folder per instance key. */
export const STATE_DIR = "state";
/** The instance key's salt, in its state folder. */
export const SALT_FILE = "keys.salt";
/** The identity the instance key is bound to, in its state folder. */
export const BINDING_FILE = "identity.json";
/** Below the data folder: `<key>/<storyId>/`. */
export const STORIES_DIR = "stories";
/** A story's key, in its folder. */
export const STORY_KEY_FILE = "story.key";

/** An instance key as instanceKey makes it (src/identity.ts): never a path separator, `.` or `..`. */
const KEY_NAME = /^[a-z0-9_][a-z0-9_-]{0,63}$/;
/** A story id as the story commands take it (src/story/cli/index.ts). */
const STORY_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** A purpose: one word, part of the derivation's info. */
const PURPOSE = /^[a-z][a-z-]{0,31}$/;
const SECRET_TEXT = /^[0-9a-f]{64}$/;
const FINGERPRINT = /^([0-9a-f]{8}):([0-9a-f]{64})$/;
/** A secret file is at most this long (64 hex digits and a newline; a little slack for CRLF). */
const SECRET_MAX_BYTES = 128;
/** identity.json is at most this long. */
const BINDING_MAX_BYTES = 16 * 1024;
/** identity.json names at most this many profiles. */
const BINDING_PROFILES_MAX = 32;
/** `doctor` lists at most this many entries in all, across the folders it counts. */
const COUNT_MAX = 4096;
const NONBLOCK = constants.O_NONBLOCK ?? 0;

const checkKey = (key: string): string => {
  if (!KEY_NAME.test(key)) throw new TypeError(`"${key}" is not an instance key`);
  return key;
};

/** The instance key of a profile: OD-08's key of its host, never its name (B-025). */
export function storeKey(profile: { baseUrl: string }): string {
  return instanceKey(new URL(profile.baseUrl).host);
}

/** `<data>/state/<key>`: what the CLI keeps for one instance key, whatever profile names it. */
export function stateFolder(dataDir: string, key: string): string {
  return path.join(dataDir, STATE_DIR, checkKey(key));
}

export function saltFile(dataDir: string, key: string): string {
  return path.join(stateFolder(dataDir, key), SALT_FILE);
}

export function bindingFile(dataDir: string, key: string): string {
  return path.join(stateFolder(dataDir, key), BINDING_FILE);
}

export function storyKeyFile(dataDir: string, key: string, storyId: string): string {
  if (!STORY_ID.test(storyId)) throw new TypeError(`"${storyId}" is not a story id`);
  return path.join(dataDir, STORIES_DIR, checkKey(key), storyId, STORY_KEY_FILE);
}

/**
 * mkdirPrivate, where another process making the same folder at the same moment is no failure:
 * afterwards a real folder (not a link) must be there, else the first failure is thrown.
 */
function ensureFolder(dir: string, root?: string): void {
  try {
    mkdirPrivate(dir, root ? { root } : {});
  } catch (error) {
    try {
      if (lstatSync(dir).isDirectory()) return;
    } catch {
      /* the first failure says why */
    }
    throw error;
  }
}

/**
 * A secret that was to be destroyed may still be there: a file that cannot be removed, or a folder whose names cannot all
 * be read. The message names it below the data folder, never by an absolute path.
 */
export class SecretStaysError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "SecretStaysError";
  }
}

const notRemoved = (error: unknown, file: string, dataDir: string): SecretStaysError =>
  new SecretStaysError(
    errnoCode(error),
    `${relativePath(file, dataDir)} in the data folder could not be removed (${errnoCode(error)}): the program that has it open must let it go, or the user removes it`,
  );

type SecretRead = { state: "ok"; key: Buffer } | { state: "absent" } | { state: "bad" };

/** The temporary names a secret file is written under before it is linked: `.<name>.<16 hex>.tmp`. */
const tempsOf = (file: string): RegExp => new RegExp(`^\\.${path.basename(file).replace(/\./g, "\\.")}\\.[0-9a-f]{16}\\.tmp$`);

/**
 * Removes the temporary names beside `file`: with `ino`, only the ones that are a second link of
 * that file (a creator killed between its link and its removal, or one about to remove it);
 * without, every one (a destroyed secret leaves no copy). Never follows a link. Returns the first one
 * that is still there with its error, and why the folder's names could not all be read, if so.
 */
function clearTemps(file: string, ino?: number): { stays?: { file: string; error: unknown }; unread?: unknown } {
  const dir = path.dirname(file);
  const temp = tempsOf(file);
  let stays: { file: string; error: unknown } | undefined;
  const budget: NameBudget = { left: COUNT_MAX, capped: false };
  const names = folderNames(dir, budget).filter((name) => temp.test(name));
  for (const name of names) {
    const full = path.join(dir, name);
    // A name that another process is removing right now may refuse the lstat too on Windows, so both are tried again.
    const remove = (): void => {
      const stat = lstatSync(full);
      if (ino === undefined ? !stat.isDirectory() : stat.isFile() && stat.ino === ino) unlinkSync(full);
    };
    try {
      // The names share one wait: once one has stayed, each other is tried once.
      if (stays === undefined) retryBriefly(remove);
      else remove();
    } catch (error) {
      if (errnoCode(error) !== "ENOENT") stays ??= { file: full, error };
    }
  }
  const unread = budget.failed ?? (budget.capped ? Object.assign(new Error("too many names"), { code: "EOVERFLOW" }) : undefined);
  return { ...(stays ? { stays } : {}), ...(unread === undefined ? {} : { unread }) };
}

/**
 * A secret file without following a link and without blocking on a FIFO: `ok` only for a regular
 * file with one link that holds 64 hex digits; `absent` when there is none; `bad` for anything else.
 * With `repair`, a second link that is one of its own temporary names is removed first (`doctor`
 * reads without it, and writes nothing).
 */
function readSecret(file: string, repair = true): SecretRead {
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | NOFOLLOW | NONBLOCK);
  } catch (error) {
    // No file there, or a file where its folder would be: nothing to read.
    return errnoCode(error) === "ENOENT" || errnoCode(error) === "ENOTDIR" ? { state: "absent" } : { state: "bad" };
  }
  try {
    let stat = fstatSync(fd);
    // Another reader may remove the same temporary name first: the count is read again either way.
    if (repair && stat.isFile() && stat.nlink > 1) {
      clearTemps(file, stat.ino);
      stat = fstatSync(fd);
    }
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > SECRET_MAX_BYTES) return { state: "bad" };
    const buffer = Buffer.alloc(SECRET_MAX_BYTES);
    const length = readSync(fd, buffer, 0, buffer.length, 0);
    const text = buffer.toString("utf8", 0, length).trim();
    return SECRET_TEXT.test(text) ? { state: "ok", key: Buffer.from(text, "hex") } : { state: "bad" };
  } catch {
    return { state: "bad" };
  } finally {
    closeSync(fd);
  }
}

/** Errno codes of a file system that has no hard links (FAT, exFAT, some network shares). */
const NO_HARD_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EXDEV", "EMLINK"]);

/** Writes `bytes` to a new file (exclusive, never through a link, 0600) and flushes it. */
function writeNew(file: string, bytes: Buffer): void {
  const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, 0o600);
  try {
    writeAll(nodeFs, fd, bytes);
    nodeFs.fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * Creates a secret file whole or not at all: 32 random bytes in hex, written to an exclusive
 * temporary file, flushed, then hard-linked to `file`, which fails when it exists. On a file
 * system without hard links the bytes are written to `file` itself, exclusively. Returns the
 * secret the file holds afterwards, which is another process's when it won the race; undefined
 * when it cannot be created or holds anything else. With `folder`, the folder is made 0700 first.
 */
function createSecret(file: string, folder: boolean): Buffer | undefined {
  const dir = path.dirname(file);
  if (folder) {
    try {
      ensureFolder(dir);
    } catch {
      return undefined;
    }
  }
  const bytes = Buffer.from(`${randomBytes(32).toString("hex")}\n`, "utf8");
  const temp = path.join(dir, `.${path.basename(file)}.${randomBytes(8).toString("hex")}.tmp`);
  try {
    writeNew(temp, bytes);
    try {
      // Tried again on Windows first: there EPERM may pass, and the fallback below writes the file not whole at once.
      retryBriefly(() => linkSync(temp, file));
    } catch (error) {
      const code = errnoCode(error);
      if (NO_HARD_LINKS.has(code)) writeNew(file, bytes);
      else if (code !== "EEXIST") return undefined;
    }
  } catch (error) {
    if (errnoCode(error) !== "EEXIST") return undefined;
  } finally {
    // One that stays is judged by the read below: this call returns the secret `file` holds, or none.
    removeTemp(temp);
  }
  try {
    fsyncDir(nodeFs, dir);
  } catch {
    /* the file is complete; only its survival of a power loss is less certain */
  }
  const read = readSecret(file);
  return read.state === "ok" ? read.key : undefined;
}

function secretAt(file: string, create: boolean, folder = true): Buffer | undefined {
  const read = readSecret(file);
  if (read.state === "ok") return read.key;
  return read.state === "absent" && create ? createSecret(file, folder) : undefined;
}

/**
 * The installation key: <config>/history.key, 32 random bytes in hex, created whole when first
 * needed (0600, exclusive, as the salt is), never printed (B-252). Read as the salt is: never
 * through a link, bounded, never blocking. Undefined when it cannot be read or created, or holds
 * anything else: the line then has no fingerprint. The config folder is not created here.
 */
export function installKey(configDir: string, create = true): Buffer | undefined {
  return secretAt(path.join(configDir, INSTALL_KEY_FILE), create, false);
}

/** A derived key with its id: never printed, sent or stored. */
export interface DerivedKey {
  /** 8 hex digits of the SHA-256 of the derived key: tells fingerprints of different keys apart. */
  id: string;
  key: Buffer;
}

export interface KeyFolders {
  configDir: string;
  dataDir: string;
}

/**
 * HKDF-SHA256 from the installation key with the instance key's salt and the info
 * `ai-4-snow <purpose> v2\0<key>`. With `create`, a missing installation key or salt is created;
 * undefined when either cannot be read (or created): the caller leaves its fingerprint out.
 */
export function deriveKey(purpose: string, key: string, folders: KeyFolders, create = true): DerivedKey | undefined {
  if (!PURPOSE.test(purpose)) throw new TypeError(`"${purpose}" is not a key purpose`);
  const salt = secretAt(saltFile(folders.dataDir, key), create);
  const ikm = salt && installKey(folders.configDir, create);
  if (!salt || !ikm) return undefined;
  const derived = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from(`ai-4-snow ${purpose} v2\0${key}`, "utf8"), 32));
  return { id: createHash("sha256").update(derived).digest("hex").slice(0, 8), key: derived };
}

/** A fingerprint of `text` under a derived key: `<keyId>:<HMAC-SHA256 hex>`. */
export function keyedFingerprint(derived: DerivedKey, text: string | Uint8Array): string {
  return `${derived.id}:${createHmac("sha256", derived.key).update(text).digest("hex")}`;
}

/**
 * Two fingerprints: `same` or `changed` only under one key id; `unknown` under different ids, and
 * for anything without a key id (B-252's per-profile HMACs) or missing.
 */
export function compareFingerprints(a: unknown, b: unknown): "same" | "changed" | "unknown" {
  const left = typeof a === "string" ? FINGERPRINT.exec(a) : null;
  const right = typeof b === "string" ? FINGERPRINT.exec(b) : null;
  if (!left || !right || left[1] !== right[1]) return "unknown";
  return left[2] === right[2] ? "same" : "changed";
}

/**
 * Removes one file or link (never what a link points to), and every temporary name beside it, so
 * no copy of the secret stays; true when the file was there. Throws a SecretStaysError when one
 * cannot be removed, or when the folder cannot be read whole and so may hold one: before the file
 * goes, so the same call can be made again.
 */
function removeEntry(file: string, dataDir: string): boolean {
  const { stays, unread } = clearTemps(file);
  if (stays) throw notRemoved(stays.error, stays.file, dataDir);
  if (unread !== undefined) {
    const code = errnoCode(unread);
    // No folder, or a file in its place: no secret of ours is there.
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    const folder = `${relativePath(path.dirname(file), dataDir)} in the data folder`;
    const why = code === "EOVERFLOW" ? `holds more than ${COUNT_MAX} names` : `could not be read whole (${code})`;
    throw new SecretStaysError(code, `${folder} ${why}: a copy of the key ${path.basename(file)} may still be there, so it was not destroyed`);
  }
  try {
    retryBriefly(() => unlinkSync(file));
  } catch (error) {
    if (errnoCode(error) === "ENOENT" || errnoCode(error) === "ENOTDIR") return false;
    throw notRemoved(error, file, dataDir);
  }
  try {
    fsyncDir(nodeFs, path.dirname(file));
  } catch {
    /* removed; only its durability across a power loss is less certain */
  }
  return true;
}

/**
 * The step `forget` runs (B-298): deletes the instance key's salt, so every fingerprint made under
 * it compares `unknown` from now on and the next one is made under a new key id. Other instance
 * keys keep theirs. True when there was a salt.
 */
export function destroySalt(dataDir: string, key: string): boolean {
  return removeEntry(saltFile(dataDir, key), dataDir);
}

/**
 * A story's key, `<data>/stories/<key>/<storyId>/story.key` (0600 in 0700 folders): created once,
 * when the story is, then read. B-907's value hashes are HMAC(story.key, value). Undefined when it
 * cannot be read or created, or after destroyStoryKey (then only with `create`, as a new key).
 */
export function storyKey(dataDir: string, key: string, storyId: string, create = true): Buffer | undefined {
  return secretAt(storyKeyFile(dataDir, key, storyId), create);
}

/** Deletes a story's key, and with it every value hash made under it. True when there was one. */
export function destroyStoryKey(dataDir: string, key: string, storyId: string): boolean {
  return removeEntry(storyKeyFile(dataDir, key, storyId), dataDir);
}

// ---------------------------------------------------------------------------------------------
// The identity an instance key is bound to

/** identity.json: the host and the instance_id first reported for the key, and the profiles seen using it. */
export interface Binding {
  v: 1;
  key: string;
  /** The host, lowercased, without a port or a trailing dot. */
  host: string;
  /** Absent until a run or a discover reports one. */
  instanceId?: string;
  /** When it was bound (or last rebound by a full discover). */
  at: string;
  /** Profile names that used the key: its aliases, in code-point order (the first 32). */
  profiles: string[];
}

/** The key's stores belong to another instance than the one just seen (B-312's `identity` reason). */
export interface IdentityStale {
  reason: "identity";
  detail: string;
}

export interface BindResult {
  stale: false | IdentityStale;
  /** A full discover moved the binding to the instance it read, and destroyed the key's salt. */
  rebound?: boolean;
  /** What the caller says as a warning: an instance_id that is no id, a record that did not read. */
  notes?: string[];
}

/** A host and a time as the binding keeps them; a record holding anything else does not read. */
const BINDING_HOST = /^[\x21-\x7e]{1,255}$/;
const BINDING_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

/** An instance_id as the binding keeps it: printable ASCII without spaces, at most 128 characters. */
const INSTANCE_ID = /^[\x21-\x7e]{1,128}$/;

/** The instance_id a run reported, trimmed, when it is an id (printable, 1 to 128 characters); undefined otherwise. */
export function instanceIdOf(value: unknown): string | undefined {
  const given = typeof value === "string" ? value.trim() : "";
  return INSTANCE_ID.test(given) ? given : undefined;
}

const hostOf = (host: string): string => host.trim().toLowerCase().replace(/:\d*$/, "").replace(/\.+$/, "");

const sameId = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

type BindingRead = { state: "ok"; binding: Binding } | { state: "absent" } | { state: "bad" };

function loadBinding(dataDir: string, key: string): BindingRead {
  const file = bindingFile(dataDir, key);
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | NOFOLLOW | NONBLOCK);
  } catch (error) {
    return errnoCode(error) === "ENOENT" || errnoCode(error) === "ENOTDIR" ? { state: "absent" } : { state: "bad" };
  }
  let text: string;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > BINDING_MAX_BYTES) return { state: "bad" };
    const buffer = Buffer.alloc(BINDING_MAX_BYTES);
    text = buffer.toString("utf8", 0, readSync(fd, buffer, 0, buffer.length, 0));
  } catch {
    return { state: "bad" };
  } finally {
    closeSync(fd);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { state: "bad" };
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return { state: "bad" };
  const record = value as Record<string, unknown>;
  const strings =
    typeof record.key === "string" &&
    typeof record.host === "string" &&
    BINDING_HOST.test(record.host) &&
    typeof record.at === "string" &&
    BINDING_AT.test(record.at) &&
    !Number.isNaN(Date.parse(record.at));
  const id = record.instanceId === undefined || (typeof record.instanceId === "string" && INSTANCE_ID.test(record.instanceId));
  const profiles = Array.isArray(record.profiles) && record.profiles.length <= BINDING_PROFILES_MAX && record.profiles.every((p) => typeof p === "string");
  if (record.v !== 1 || !strings || !id || !profiles || record.key !== key) return { state: "bad" };
  return { state: "ok", binding: record as unknown as Binding };
}

/** identity.json, read without following a link and bounded; undefined when absent or not a record this version reads. */
export function readBinding(dataDir: string, key: string): Binding | undefined {
  const read = loadBinding(dataDir, key);
  return read.state === "ok" ? read.binding : undefined;
}

/**
 * B-239: the history key the sweep uses for the `scriptHmac` of an old started line: only a key
 * that exists, and only while the instance key's binding reads and names this host, so the sweep
 * never creates a key or a binding for a host it only read in a line, nor uses a key bound to
 * another host. Undefined otherwise, and for a host that names no instance key.
 */
export function journalKey(folders: KeyFolders, host: string): DerivedKey | undefined {
  let key: string;
  try {
    key = instanceKey(host);
    checkKey(key);
  } catch {
    return undefined;
  }
  const binding = readBinding(folders.dataDir, key);
  if (!binding || binding.host !== hostOf(host)) return undefined;
  return deriveKey("history", key, folders, false);
}

/**
 * FIX-161: when the instance key of `host` was bound (identity.json's `at`), only while that binding reads and names this host;
 * undefined otherwise. A sweep's `scriptHmac` of a line older than this is not vouched for by the binding.
 */
export function journalBoundAt(folders: KeyFolders, host: string): string | undefined {
  try {
    const key = instanceKey(host);
    checkKey(key);
    const binding = readBinding(folders.dataDir, key);
    return binding && binding.host === hostOf(host) ? binding.at : undefined;
  } catch {
    return undefined;
  }
}

export interface Sighting {
  /** The profile's host. */
  host: string;
  /** The instance_id the instance reported, when it reported one. */
  instanceId?: string | undefined;
  profile: string;
  /** The clock, read only when a binding is written. */
  now: () => number;
  /** A full discover: binds the key to what it read, also over another binding. */
  rebind?: boolean;
}

/**
 * Binds the instance key to its host and the first instance_id reported for it, and checks every
 * later sighting: another instance_id, or another host behind the same key, gives `stale:
 * identity`, and the binding stays as it was. Under `rebind` (a full discover) the binding moves
 * instead, and the key's salt is destroyed, so the new instance's fingerprints get a new key id
 * and never compare with the old one's. An instance_id that is no id (over 128 characters, a
 * space or a control character) is never stored or compared: a note says so. A record that does
 * not read is bound again, with a note. The profile is recorded as an alias of the key (the first
 * 32). Throws a LocalIoError when the record cannot be written (the caller makes that a warning);
 * never sends anything. Not under a lock: two first sightings at one moment both bind, the last
 * one wins.
 */
export function bindIdentity(dataDir: string, key: string, seen: Sighting): BindResult {
  const file = bindingFile(dataDir, key);
  const host = hostOf(seen.host);
  const notes: string[] = [];
  const given = seen.instanceId?.trim() || undefined;
  if (given !== undefined && !INSTANCE_ID.test(given))
    notes.push(`the instance reported an instance_id that is no id: the stores of instance key "${key}" were not checked against it`);
  const instanceId = given !== undefined && INSTANCE_ID.test(given) ? given : undefined;
  const read = loadBinding(dataDir, key);
  if (read.state === "bad") notes.push(`the identity record of instance key "${key}" did not read: it is bound again to what this command saw`);
  const result = (rest: Omit<BindResult, "notes">): BindResult => (notes.length ? { ...rest, notes } : rest);
  const write = (binding: Binding): void => {
    ensureFolder(path.dirname(file), dataDir);
    writeFileAtomic(file, `${JSON.stringify(binding)}\n`, { root: dataDir });
  };
  const at = (): string => new Date(seen.now()).toISOString();
  const aliases = (known: readonly string[]): string[] =>
    known.includes(seen.profile) || known.length >= BINDING_PROFILES_MAX ? [...known] : [...known, seen.profile].sort();
  const fresh = (profiles: readonly string[]): Binding => ({ v: 1, key, host, ...(instanceId ? { instanceId } : {}), at: at(), profiles: aliases(profiles) });
  if (read.state !== "ok") {
    // A salt without a binding that reads may be another instance's: it goes, so no fingerprint links the two.
    if (destroySalt(dataDir, key)) {
      notes.push(`the fingerprint key of instance key "${key}" was replaced: its earlier fingerprints now compare as unknown`);
    }
    write(fresh([]));
    return result({ stale: false });
  }
  const bound = read.binding;
  const otherHost = bound.host !== host;
  const otherId = instanceId !== undefined && bound.instanceId !== undefined && !sameId(bound.instanceId, instanceId);
  if (otherHost || otherId) {
    if (seen.rebind && instanceId) {
      destroySalt(dataDir, key);
      write(fresh([]));
      return result({ stale: false, rebound: true });
    }
    const what = otherHost ? `host ${host}` : "another instance_id";
    return result({
      stale: {
        reason: "identity",
        detail: `the stores of instance key "${key}" were bound at ${bound.at} to host ${bound.host}${bound.instanceId ? " and its instance_id" : ""}; profile "${seen.profile}" now reaches ${what}: a clone, reset or re-pointed profile is suspected`,
      },
    });
  }
  const profiles = aliases(bound.profiles);
  const fill = instanceId !== undefined && bound.instanceId === undefined;
  if (fill || profiles.join("\n") !== bound.profiles.join("\n")) write({ ...bound, ...(fill ? { instanceId } : {}), profiles });
  return result({ stale: false });
}

// ---------------------------------------------------------------------------------------------
// What `doctor` reports: presence and counts, never a value

export interface KeyInventory {
  /** The installation key: absent, usable, or present but unusable (not 64 hex digits, not a file). */
  install: "absent" | "ok" | "bad";
  /** POSIX: the installation key is readable or writable by others than its owner. */
  installLoose: boolean;
  /** Salts that read, and those that do not. */
  salts: number;
  badSalts: number;
  /** Story keys that read, and those that do not. */
  storyKeys: number;
  badStoryKeys: number;
  /** A folder held more entries than were counted. */
  capped: boolean;
}

/** How many names may still be read, and whether folderNames left some out: past that number, or for an error. */
interface NameBudget {
  left: number;
  capped: boolean;
  failed?: unknown;
}

/**
 * The names in a folder, without following a link, at most `budget.left` of them in all; sets `budget.capped` when some
 * were left out, and `budget.failed` to the first error that kept names from being read (ELOOP for a link).
 */
function folderNames(dir: string, budget: NameBudget): string[] {
  const out: string[] = [];
  let handle: Dir;
  try {
    const stat = lstatSync(dir);
    if (!stat.isDirectory()) throw Object.assign(new Error("not a folder"), { code: stat.isSymbolicLink() ? "ELOOP" : "ENOTDIR" });
    handle = opendirSync(dir);
  } catch (error) {
    budget.failed ??= error;
    return out;
  }
  try {
    for (let entry = handle.readSync(); entry; entry = handle.readSync()) {
      if (budget.left <= 0) {
        budget.capped = true;
        break;
      }
      budget.left--;
      out.push(entry.name);
    }
  } catch (error) {
    // A folder that vanished or cannot be read further: what was listed counts, unless the caller needs every name.
    budget.failed ??= error;
  } finally {
    handle.closeSync();
  }
  return out;
}

/** The keys this installation holds, counted; reads every file without following a link and writes nothing. */
export function inventoryKeys(folders: KeyFolders, platform: NodeJS.Platform = process.platform): KeyInventory {
  const installFile = path.join(folders.configDir, INSTALL_KEY_FILE);
  let install: KeyInventory["install"] = "absent";
  let installLoose = false;
  try {
    const stat = lstatSync(installFile);
    install = readSecret(installFile, false).state === "ok" ? "ok" : "bad";
    installLoose = platform !== "win32" && (stat.mode & 0o077) !== 0;
  } catch (error) {
    if (errnoCode(error) !== "ENOENT") install = "bad";
  }
  const capped = { left: COUNT_MAX, capped: false };
  let salts = 0;
  let badSalts = 0;
  const stateRoot = path.join(folders.dataDir, STATE_DIR);
  for (const key of folderNames(stateRoot, capped)) {
    if (!KEY_NAME.test(key)) continue;
    const read = readSecret(path.join(stateRoot, key, SALT_FILE), false);
    if (read.state === "ok") salts++;
    else if (read.state === "bad") badSalts++;
  }
  let storyKeys = 0;
  let badStoryKeys = 0;
  const storiesRoot = path.join(folders.dataDir, STORIES_DIR);
  for (const key of folderNames(storiesRoot, capped)) {
    if (!KEY_NAME.test(key)) continue;
    for (const story of folderNames(path.join(storiesRoot, key), capped)) {
      if (!STORY_ID.test(story)) continue;
      const read = readSecret(path.join(storiesRoot, key, story, STORY_KEY_FILE), false);
      if (read.state === "ok") storyKeys++;
      else if (read.state === "bad") badStoryKeys++;
    }
  }
  return { install, installLoose, salts, badSalts, storyKeys, badStoryKeys, capped: capped.capped };
}
