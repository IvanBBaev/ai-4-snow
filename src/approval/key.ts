// The approval key: made, stored, pinned, replaced (B-902 stub; B-913 fills it).
import { notBuilt } from "../story/types.js";
import type { KeyFp } from "../story/types.js";

/** approval-key.v1: the public half, pinned per instance. */
export interface ApprovalKeyRecord {
  v: 1;
  keyFp: KeyFp;
  publicKey: string;
  createdAt: string;
  reserved: { hardware: null };
}

export interface KeyApi {
  /** Creates the key, protected by the person's passphrase. */
  create(dir: string, passphrase: string, nowMs: number): Promise<ApprovalKeyRecord>;
  /** The public record of the key in a directory, if there is one. */
  load(dir: string): Promise<ApprovalKeyRecord | null>;
  fingerprint(publicKey: string): KeyFp;
}

export const create: KeyApi["create"] = () => notBuilt("B-913");
export const load: KeyApi["load"] = () => notBuilt("B-913");
export const fingerprint: KeyApi["fingerprint"] = () => notBuilt("B-913");
