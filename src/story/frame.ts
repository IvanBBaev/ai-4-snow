// The frame record: build, sign, verify, check (B-902 stub; B-908 fills it).
import { notBuilt } from "./types.js";
import type {
  AccountKind,
  Budget,
  Cadence,
  Channel,
  DataClass,
  EnvRole,
  FrameId,
  FrameRefusal,
  Identifier,
  IsoTime,
  KeyFp,
  KindName,
  SigningMode,
  StoryId,
} from "./types.js";

/** The frame's refusals beyond the six B-902 reserves; B-279 reserves them too (B-908). */
export type FrameCheckFailure = FrameRefusal | "horizon" | "kind-not-enabled" | "cadence" | "reserved";

/** frame.v1: the signed record of what an agent may attempt. */
export interface Frame {
  v: 1;
  story: StoryId;
  instance: string;
  revision: number;
  prevFrameId: FrameId | null;
  issuedAt: IsoTime;
  expiresAt: IsoTime;
  storyExpiresAt: IsoTime;
  classes: DataClass[];
  env: EnvRole;
  account: AccountKind;
  kinds: KindName[];
  tables: Identifier[];
  cadence: Cadence;
  channel: Channel;
  signing: SigningMode;
  budget: Budget;
  keyFp: KeyFp;
  reserved: { delivery: null; extension: null };
  signature?: string;
}

export interface FrameApi {
  /** `H("frame", the record without its signature)`. */
  frameId(frame: Frame): FrameId;
  /** Checks a frame against the rules of story-v1 §7; `null` when it holds. */
  check(frame: Frame, nowMs: number): FrameCheckFailure | null;
  /** Verifies the signature against the pinned key. */
  verify(frame: Frame, publicKey: string): boolean;
}

export const frameId: FrameApi["frameId"] = () => notBuilt("B-908");
export const check: FrameApi["check"] = () => notBuilt("B-908");
export const verify: FrameApi["verify"] = () => notBuilt("B-908");
