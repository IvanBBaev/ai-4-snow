// The approval key (B-913; OD-41 D1, OD-52 I4-Q6, OD-53 I4-U9): made, stored, pinned, opened. An Ed25519 key pair whose
// PKCS#8 private half is kept only under AES-256-GCM, with a key that scrypt derives from the person's passphrase, in
// approval-key.v1 at a pinned path; src/approval/key-file.ts holds the file's rules. A lost key is removed by hand and
// made again (B-915 journals `key-replaced`); v1 has no `rotate`.
import type { KeyObject } from "node:crypto";
import { createKey, fingerprint as keyFingerprint, loadKey, unlockKey } from "./key-file.js";
import type { ApprovalKeyRecord, CreateOptions, PrivacyOptions } from "./key-file.js";
import type { KeyFp } from "../story/types.js";

export { KDF, KEY_FILE, MIN_PASSPHRASE, NEW_KEY_MS } from "./key-file.js";
export type { ApprovalKeyFile, ApprovalKeyRecord, PrivacyOptions, SealedKey } from "./key-file.js";

export interface KeyApi {
  /** Creates the key, protected by the person's passphrase; refuses while a key exists. */
  create(dir: string, passphrase: string, nowMs: number, options?: CreateOptions): Promise<ApprovalKeyRecord>;
  /** The public record of the key in a directory, if there is one; refuses a file outside approval-key.v1 or open to others. */
  load(dir: string, options?: PrivacyOptions): Promise<ApprovalKeyRecord | null>;
  /** "SHA256:" and the base64url SHA-256 of the public key's DER SPKI. */
  fingerprint(publicKey: string): KeyFp;
  /** The private key the passphrase opens; null for a wrong passphrase or a changed file (they read alike). */
  unlock(dir: string, passphrase: string, options?: PrivacyOptions): Promise<KeyObject | null>;
}

export const create: KeyApi["create"] = (dir, passphrase, nowMs, options) => createKey(dir, passphrase, nowMs, options);
export const load: KeyApi["load"] = (dir, options) => loadKey(dir, options);
export const fingerprint: KeyApi["fingerprint"] = (publicKey) => keyFingerprint(publicKey);
export const unlock: KeyApi["unlock"] = (dir, passphrase, options) => unlockKey(dir, passphrase, options);
