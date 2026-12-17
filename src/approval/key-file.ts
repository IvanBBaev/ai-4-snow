// The approval key's file (B-913; OD-41 D1, OD-52 I4-Q6, OD-53 I4-U9), behind src/approval/key.ts: an Ed25519 key pair whose PKCS#8 private half is kept
// only under AES-256-GCM, with a key that scrypt derives from the person's passphrase, in approval-key.v1:
//
//   <folder>/approval-key.v1.json   the file 0600 and its folder 0700, owned by the person, no link (POSIX); on Windows
//                                   no broad group in either's ACL (B-104's check)
//     v, keyFp, publicKey, createdAt, reserved   the public record that load() returns and an instance policy pins;
//                                   publicKey is base64 DER SPKI, keyFp "SHA256:" + base64url(SHA-256(the SPKI bytes))
//     sealed.kdf      scrypt, N = 2^17, r = 8, p = 1, maxmem 256 MiB, 32 bytes, with its salt: unlock knows this set only
//     sealed.cipher   "aes-256-gcm", with sealed.iv, sealed.tag and sealed.ciphertext (the PKCS#8 DER)
//
// The AAD is signedText("approval-key", the file without its iv, tag and ciphertext): every public field and every
// parameter, so a changed one fails the unlock as a wrong passphrase does, and the public key of the opened private key
// must equal the stored one. A file outside the schema, or whose createdAt names no real instant, is refused at load.
//
// The folder is pinned to the OS default under os.userInfo().homedir: no AI4SNOW_* or XDG_* variable moves it, and only
// tests pass another (CliDeps.approvalKeyDir). create() refuses while a key exists: a lost key is removed by hand and
// made again (B-915 journals `key-replaced`); v1 has no `rotate`. Every buffer that held the passphrase, the derived key
// or the private key is zeroed once used.
import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, scrypt } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { closeSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import type { Stats } from "node:fs";
import os from "node:os";
import path from "node:path";
import { systemAclReader, grantsBroadAccess } from "../acl.js";
import type { AclReader } from "../acl.js";
import { signedText } from "../canon.js";
import { ConfigError, InputError } from "../errors.js";
import type { KeyFp } from "../story/types.js";

/** approval-key.v1's public record: what load() returns and an instance policy pins. */
export interface ApprovalKeyRecord {
  v: 1;
  keyFp: KeyFp;
  publicKey: string;
  createdAt: string;
  reserved: { hardware?: null };
}

/** The sealed private half, as approval-key.v1 stores it beside the public record. */
export interface SealedKey {
  kdf: { name: "scrypt"; N: number; r: number; p: number; maxmem: number; keylen: number; salt: string };
  cipher: "aes-256-gcm";
  iv: string;
  tag: string;
  ciphertext: string;
}

/** The file: the public record and its sealed private half. */
export interface ApprovalKeyFile extends ApprovalKeyRecord {
  sealed: SealedKey;
}

/** The file's name in its folder. */
export const KEY_FILE = "approval-key.v1.json";
/** The one parameter set unlock knows (OD-53 I4-U9: Node's default maxmem of 32 MiB refuses N = 2^17 with r = 8). */
export const KDF = { name: "scrypt", N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024, keylen: 32 } as const;
/** A chosen passphrase has at least this many characters; an empty answer generates one. */
export const MIN_PASSPHRASE = 16;
/** NEW KEY shows while the key is younger than this, as on B-912's card (src/story/card.ts NEW_KEY_MS). */
export const NEW_KEY_MS = 24 * 60 * 60 * 1000;

const CIPHER = "aes-256-gcm";
const DOMAIN = "approval-key";
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** Ed25519's DER SPKI is 44 bytes and its PKCS#8 48, so their base64 lengths are fixed. */
const SPKI_B64 = /^[A-Za-z0-9+/]{59}=$/;
const KEY_FP = /^SHA256:[A-Za-z0-9_-]{43}$/;
const CREATED_AT = /^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\.[0-9]{3})?Z$/;
/** Canonical base64 of `bytes` bytes: the last character before the padding carries only the bits left. */
const B64 = (bytes: number) =>
  new RegExp(`^[A-Za-z0-9+/]{${4 * Math.floor(bytes / 3) + (bytes % 3)}}${bytes % 3 === 0 ? "" : bytes % 3 === 1 ? "[AQgw]==" : "[AEIMQUYcgkosw048]="}$`);
const SALT_B64 = B64(SALT_BYTES);
const IV_B64 = B64(IV_BYTES);
const TAG_B64 = B64(TAG_BYTES);
const PKCS8_B64 = B64(48);
const AGAIN = "the person removes it by hand and runs `ai-4-snow approval-key init` again, in their own terminal";

/**
 * The pinned folder: under os.userInfo().homedir (the account's home as the system records it, not $HOME), never moved by
 * AI4SNOW_* or XDG_*. Windows' is fixed too, though story-v1 makes no key there (OD-77 E17-Q8).
 */
export function defaultKeyDir(platform: NodeJS.Platform, homedir?: string): string {
  let home = homedir;
  if (home === undefined) {
    try {
      home = os.userInfo().homedir;
    } catch {
      throw new ConfigError("the account's home folder cannot be found, so the approval key's pinned folder is unknown");
    }
  }
  if (!home) throw new ConfigError("the account's home folder cannot be found, so the approval key's pinned folder is unknown");
  return platform === "win32" ? path.win32.join(home, "AppData", "Local", "ai-4-snow", "approval") : path.posix.join(home, ".config", "ai-4-snow", "approval");
}

/** "SHA256:" and the base64url SHA-256 of the public key's DER SPKI, without padding (43 characters). */
export function fingerprint(publicKey: string): KeyFp {
  if (typeof publicKey !== "string" || !SPKI_B64.test(publicKey) || Buffer.from(publicKey, "base64").toString("base64") !== publicKey)
    throw new InputError("fingerprint: the public key is not the base64 DER SPKI of an Ed25519 key");
  return `SHA256:${createHash("sha256").update(Buffer.from(publicKey, "base64")).digest("base64url")}`;
}

/** The instant a createdAt names, or null when it names none (month 13, 25:61:61, 30 February). */
export function instantOf(createdAt: unknown): number | null {
  if (typeof createdAt !== "string" || !CREATED_AT.test(createdAt)) return null;
  const ms = Date.parse(createdAt);
  if (!Number.isFinite(ms)) return null;
  const iso = new Date(ms).toISOString();
  return iso === (createdAt.length === 20 ? `${createdAt.slice(0, 19)}.000Z` : createdAt) ? ms : null;
}

/** NEW KEY: the key was made under 24 hours ago (a creation time ahead of the clock counts as new). */
export function isNewKey(createdAtMs: number, nowMs: number): boolean {
  return !(nowMs - createdAtMs >= NEW_KEY_MS);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const sameKeys = (value: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []) =>
  required.every((key) => Object.hasOwn(value, key)) && Object.keys(value).every((key) => required.includes(key) || optional.includes(key));
const canonicalB64 = (value: unknown, pattern: RegExp): value is string =>
  typeof value === "string" && pattern.test(value) && Buffer.from(value, "base64").toString("base64") === value;

/** What makes `value` other than an approval-key.v1 file, or null: the schema's rules, and the ones it cannot say. */
export function fileProblem(value: unknown): string | null {
  if (!isRecord(value) || !sameKeys(value, ["v", "keyFp", "publicKey", "createdAt", "reserved", "sealed"])) return "its fields are not approval-key.v1's";
  if (value.v !== 1) return "its version is not 1";
  if (!canonicalB64(value.publicKey, SPKI_B64)) return "publicKey is not the base64 DER SPKI of an Ed25519 key";
  try {
    const key = createPublicKey({ key: Buffer.from(value.publicKey, "base64"), format: "der", type: "spki" });
    if (key.asymmetricKeyType !== "ed25519") return "publicKey is not an Ed25519 key";
  } catch {
    return "publicKey is not the base64 DER SPKI of an Ed25519 key";
  }
  if (typeof value.keyFp !== "string" || !KEY_FP.test(value.keyFp) || value.keyFp !== fingerprint(value.publicKey))
    return "keyFp is not the public key's fingerprint";
  if (instantOf(value.createdAt) === null) return "createdAt names no real instant";
  if (
    !isRecord(value.reserved) ||
    !sameKeys(value.reserved, [], ["hardware"]) ||
    (Object.hasOwn(value.reserved, "hardware") && value.reserved.hardware !== null)
  )
    return "reserved is not { hardware: null }";
  const sealed = value.sealed;
  if (!isRecord(sealed) || !sameKeys(sealed, ["kdf", "cipher", "iv", "tag", "ciphertext"])) return "sealed is not the sealed key";
  const kdf = sealed.kdf;
  if (!isRecord(kdf) || !sameKeys(kdf, ["name", "N", "r", "p", "maxmem", "keylen", "salt"]) || !canonicalB64(kdf.salt, SALT_B64))
    return "sealed.kdf is not a scrypt record";
  if (Object.entries(KDF).some(([field, known]) => kdf[field] !== known)) return "sealed.kdf names a parameter set this version does not know";
  if (sealed.cipher !== CIPHER) return `sealed.cipher is not ${CIPHER}`;
  if (!canonicalB64(sealed.iv, IV_B64) || !canonicalB64(sealed.tag, TAG_B64) || !canonicalB64(sealed.ciphertext, PKCS8_B64))
    return "sealed.iv, sealed.tag or sealed.ciphertext is not of its size";
  return null;
}

/** The bytes the GCM tag binds: every field but the iv, the tag and the ciphertext, domain-separated. */
function aadOf(file: ApprovalKeyRecord & { sealed: Pick<SealedKey, "kdf" | "cipher"> }): Buffer {
  const { v, keyFp, publicKey, createdAt, reserved, sealed } = file;
  return Buffer.from(signedText(DOMAIN, { v, keyFp, publicKey, createdAt, reserved, sealed: { kdf: sealed.kdf, cipher: sealed.cipher } }), "utf8");
}

function deriveKey(passphrase: string, salt: Buffer): Promise<Buffer> {
  const secret = Buffer.from(passphrase, "utf8");
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(secret, salt, KDF.keylen, { N: KDF.N, r: KDF.r, p: KDF.p, maxmem: KDF.maxmem }, (error, key) => (error ? reject(error) : resolve(key))),
  ).finally(() => secret.fill(0));
}

/** One stat, never followed: a link reads as one. */
function statOf(file: string): Stats | null {
  try {
    return lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new ConfigError(`the approval key's ${file} cannot be read (${(error as NodeJS.ErrnoException).code ?? "error"})`);
  }
}

/** Options for tests: the platform whose rules apply to the files, and Windows' ACL reader. */
export interface PrivacyOptions {
  platform?: NodeJS.Platform;
  readAcl?: AclReader;
}

/** Why the folder or the file is open to someone other than the person, or null (POSIX: owner, mode, no link; Windows: ACL). */
export function privacyProblem(dir: string, file: string | null, options: PrivacyOptions = {}): string | null {
  const platform = options.platform ?? process.platform;
  const entries: [string, string, Stats][] = [];
  const folder = statOf(dir);
  if (!folder) return null;
  entries.push(["the folder", dir, folder]);
  if (file) {
    const stats = statOf(file);
    if (stats) entries.push(["the file", file, stats]);
  }
  for (const [label, at, stats] of entries) {
    if (stats.isSymbolicLink()) return `${label} ${at} is a link`;
    if (label === "the folder" ? !stats.isDirectory() : !stats.isFile()) return `${label} ${at} is not a ${label === "the folder" ? "folder" : "file"}`;
    if (platform === "win32") {
      try {
        if (grantsBroadAccess((options.readAcl ?? systemAclReader)(at)))
          return `${label} ${at} can be read by other users of this machine (its ACL grants a broad group)`;
      } catch {
        return `the ACL of ${label} ${at} could not be checked`;
      }
      continue;
    }
    const uid = process.getuid?.();
    if (uid !== undefined && stats.uid !== uid) return `${label} ${at} belongs to another account`;
    const mode = stats.mode & 0o777;
    if (mode & 0o077) return `${label} ${at} is open to other users (mode ${mode.toString(8)}); chmod ${label === "the folder" ? "700" : "600"} it`;
  }
  return null;
}

function readFile(dir: string, options: PrivacyOptions): ApprovalKeyFile | null {
  const file = path.join(dir, KEY_FILE);
  if (!statOf(file)) return null;
  const open = privacyProblem(dir, file, options);
  if (open) throw new ConfigError(`the approval key is refused: ${open}`, "the person makes the folder 0700 and the file 0600, owned by them, with no link");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    throw new ConfigError(`the approval key ${file} cannot be read (${(error as NodeJS.ErrnoException).code ?? "error"})`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ConfigError(`the approval key ${file} is not JSON`, AGAIN);
  }
  const problem = fileProblem(parsed);
  if (problem) throw new ConfigError(`the approval key ${file} is not approval-key.v1: ${problem}`, AGAIN);
  return parsed as ApprovalKeyFile;
}

const publicOf = ({ v, keyFp, publicKey, createdAt, reserved }: ApprovalKeyFile): ApprovalKeyRecord => ({
  v,
  keyFp,
  publicKey,
  createdAt,
  reserved: { ...reserved },
});

/** Whether a key file is there, whatever it holds (init refuses then, before any prompt). */
export function keyExists(dir: string): boolean {
  return statOf(path.join(dir, KEY_FILE)) !== null;
}

/** The public record of the key in `dir`, or null; synchronous, for doctor's checks. */
export function readKeyRecord(dir: string, options: PrivacyOptions = {}): ApprovalKeyRecord | null {
  const file = readFile(dir, options);
  return file ? publicOf(file) : null;
}

export async function loadKey(dir: string, options: PrivacyOptions = {}): Promise<ApprovalKeyRecord | null> {
  return readKeyRecord(dir, options);
}

/** Writes `text` as `file`, never over one: a private temporary file, linked to its name, then removed. */
function writeNew(dir: string, file: string, text: string): void {
  const temporary = path.join(dir, `.${KEY_FILE}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  const fd = openSync(temporary, "wx", 0o600);
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    linkSync(temporary, file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new ConfigError(`an approval key exists already: ${file}`, AGAIN);
    throw error;
  } finally {
    unlinkSync(temporary);
  }
}

export async function createKey(dir: string, passphrase: string, nowMs: number, options: PrivacyOptions = {}): Promise<ApprovalKeyRecord> {
  if (typeof passphrase !== "string" || [...passphrase].length < MIN_PASSPHRASE)
    throw new InputError(`the passphrase has fewer than ${MIN_PASSPHRASE} characters`);
  if (!Number.isFinite(nowMs)) throw new InputError("the clock gave no time");
  const file = path.join(dir, KEY_FILE);
  // Refused before any key is made: a key that exists, then a folder that others reach.
  if (statOf(file)) throw new ConfigError(`an approval key exists already: ${file}`, AGAIN);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const open = privacyProblem(dir, null, options);
  if (open) throw new ConfigError(`the approval key's folder is refused: ${open}`, "the person makes the folder 0700, owned by them, with no link");
  const pair = generateKeyPairSync("ed25519");
  const publicKey = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const record: ApprovalKeyRecord = { v: 1, keyFp: fingerprint(publicKey), publicKey, createdAt: new Date(nowMs).toISOString(), reserved: { hardware: null } };
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const kdf: SealedKey["kdf"] = { ...KDF, salt: salt.toString("base64") };
  const key = await deriveKey(passphrase, salt);
  const pkcs8 = pair.privateKey.export({ type: "pkcs8", format: "der" });
  let ciphertext: Buffer;
  let tag: Buffer;
  try {
    const cipher = createCipheriv(CIPHER, key, iv, { authTagLength: TAG_BYTES });
    cipher.setAAD(aadOf({ ...record, sealed: { kdf, cipher: CIPHER } }));
    ciphertext = Buffer.concat([cipher.update(pkcs8), cipher.final()]);
    tag = cipher.getAuthTag();
  } finally {
    key.fill(0);
    pkcs8.fill(0);
  }
  const sealed: SealedKey = { kdf, cipher: CIPHER, iv: iv.toString("base64"), tag: tag.toString("base64"), ciphertext: ciphertext.toString("base64") };
  writeNew(dir, file, `${JSON.stringify({ ...record, sealed }, null, 2)}\n`);
  return record;
}

export async function unlockKey(dir: string, passphrase: string, options: PrivacyOptions = {}): Promise<KeyObject | null> {
  const file = readFile(dir, options);
  if (!file) throw new ConfigError("no approval key yet", "the person runs `ai-4-snow approval-key init` in their own terminal");
  const key = await deriveKey(passphrase, Buffer.from(file.sealed.kdf.salt, "base64"));
  let pkcs8: Buffer | undefined;
  try {
    const decipher = createDecipheriv(CIPHER, key, Buffer.from(file.sealed.iv, "base64"), { authTagLength: TAG_BYTES });
    decipher.setAAD(aadOf(file));
    decipher.setAuthTag(Buffer.from(file.sealed.tag, "base64"));
    pkcs8 = Buffer.concat([decipher.update(Buffer.from(file.sealed.ciphertext, "base64")), decipher.final()]);
  } catch {
    return null;
  } finally {
    key.fill(0);
  }
  try {
    const privateKey = createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
    const derived = createPublicKey(privateKey).export({ type: "spki", format: "der" }).toString("base64");
    if (privateKey.asymmetricKeyType !== "ed25519" || derived !== file.publicKey) throw new Error("another key");
    return privateKey;
  } catch {
    throw new ConfigError(`the approval key ${path.join(dir, KEY_FILE)} opens to another key than its public record`, AGAIN);
  } finally {
    pkcs8.fill(0);
  }
}
