// The frame record: build, sign, verify, check (B-902 stub; B-908 fills it).
import { notBuilt } from "./types.js";
import type {
  AccountKind,
  Budget,
  Channel,
  Cadence,
  DataClass,
  EnvRole,
  FrameId,
  FrameRefusal,
  Identifier,
  IsoTime,
  KeyFp,
  KindName,
  Sha256Hex,
  SigningMode,
  StoryId,
  SysId,
} from "./types.js";

/** The frame's refusals beyond the six B-902 reserves; B-279 reserves them too (B-908). */
export type FrameCheckFailure = FrameRefusal | "horizon" | "kind-not-enabled" | "cadence" | "reserved";

/** One opening fact of the `platform` block, with its source: the property itself or the family's recorded default. */
export interface FrameFact {
  value: string | null;
  source: "property" | "default";
}

/** An `x-` extension slot: bounded scalars only. Extensions return in 1.x; B-908's `checkFrame` decides what v1 admits. */
export type FrameExtension = string | number | boolean | null;

/** The frame without its signature: what `frameId` hashes and the signature covers, `reserved` and the `x-` slots included. */
export interface UnsignedFrame {
  v: 1;
  story: StoryId;
  /** Random per story; the input of the insert ids. */
  storyUid: string;
  revision: number;
  prevFrameId: FrameId | null;
  /** OD-08's key (`instanceKey`: a leading `_` or a `--hash6` suffix are possible), host, `instance_id` and build. */
  instance: { key: string; host: string; instanceId: string; build: string };
  profile: string;
  account: AccountKind;
  user: string;
  class: DataClass;
  envRole: EnvRole;
  /** One application and one named in-progress set, by sys_id. */
  application: SysId;
  updateSet: SysId;
  /** kind → the tables the frame names for it (`{kind, table}` pairs of kinds.v1). */
  kinds: Partial<Record<KindName, Identifier[]>>;
  /** The channel per kind; v1 knows `signature` only. */
  channels: Partial<Record<KindName, Channel>>;
  budget: Budget;
  cadence: Cadence;
  signing: SigningMode;
  openedAt: IsoTime;
  expiresAt: IsoTime;
  /** The story's horizon: no revision passes it. */
  storyExpiresAt: IsoTime;
  neverVersion: number;
  keyFp: KeyFp;
  policyHash: Sha256Hex;
  planHash: Sha256Hex;
  platform: { historyExpires: FrameFact; rollbackUntil: FrameFact; [fact: string]: FrameFact };
  /** Informational; never decides. */
  info?: { git?: string; ticket?: string; approver?: string; harness?: string; model?: string; refreshMode?: string; rowCap?: number; attestation?: string };
  /** Reserved for Gate B: null in v1, a non-null value is `frame: reserved`. */
  authId: SysId | null;
  provider: string | null;
  ticketDigest: Sha256Hex | null;
  reserved: { delivery: null; extension: null };
  [extension: `x-${string}`]: FrameExtension | undefined;
}

/** frame.v1: the signed record of what an agent may attempt. frameId = H("frame", the record without its signature). */
export type Frame = UnsignedFrame & { signature: string };

/** What `story frame open` is asked for; B-915 adds the facts it reads itself. */
export interface FrameRequest {
  story: StoryId;
  profile: string;
  account: AccountKind;
  class: DataClass;
  envRole: EnvRole;
  application: SysId;
  updateSet: SysId;
  kinds: UnsignedFrame["kinds"];
  signing: SigningMode;
  planHash: Sha256Hex;
}

export interface FrameApi {
  /** `H("frame", the record without its signature)`. */
  frameId(frame: UnsignedFrame | Frame): FrameId;
  /** Checks a frame against the rules of story-v1 §7; `null` when it holds. */
  check(frame: Frame, nowMs: number): FrameCheckFailure | null;
  /** Verifies the signature against the pinned key. */
  verify(frame: Frame, publicKey: string): boolean;
}

export const frameId: FrameApi["frameId"] = () => notBuilt("B-908");
export const check: FrameApi["check"] = () => notBuilt("B-908");
export const verify: FrameApi["verify"] = () => notBuilt("B-908");
