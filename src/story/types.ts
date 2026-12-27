// The story's vocabulary (B-902; docs/story/story-v1.md; OD-41…OD-45, OD-47, OD-51…OD-58): states, kinds, the
// typed refusals, the journal's event families, the seam types and the one refusal every stub raises.
// Types only, except `NotBuiltError` and `notBuilt`. src/story/**, src/approval/** and src/kinds/** import
// neither cli.ts, output.ts nor the analyzer; this file imports only the contract file src/errors.ts.

import { CliError, EXIT, FRAME_REASONS } from "../errors.js";
import type { FrameReason } from "../errors.js";

/** The backlog item that fills a module: `B-906`. */
export type ItemId = `B-${number}`;

/** What every stub raises: `precondition: not-built`, exit 3, nothing sent; `notBuilt` names the item. */
export class NotBuiltError extends CliError {
  constructor(readonly notBuilt: ItemId) {
    super(`not built yet: ${notBuilt} fills this module`, EXIT.notSent, "precondition", undefined, { reason: "not-built", notBuilt, ran: "no" });
  }
}

/** The body of every stub: refuse, fail closed. */
export function notBuilt(item: ItemId): never {
  throw new NotBuiltError(item);
}

// ---------------------------------------------------------------------------------------------
// Scalars

/** A ServiceNow sys_id: 32 lower-case hex characters. */
export type SysId = string;
/** SHA-256 as 64 lower-case hex characters (canon's H). */
export type Sha256Hex = string;
/** A story's id, chosen by the person or the agent: `^[a-z0-9][a-z0-9_-]{0,63}$`. */
export type StoryId = string;
/** The id of one frame revision: `H("frame", the record without its signature)`. */
export type FrameId = Sha256Hex;
/** The id of a card: `H("card", …)`. */
export type CardHash = Sha256Hex;
/** The fingerprint of an approval key (B-913's format). */
export type KeyFp = string;
/** A UTC time as `YYYY-MM-DDTHH:MM:SS(.mmm)Z`. */
export type IsoTime = string;
/** A table or field name: `^[a-z][a-z0-9_]{0,79}$`. */
export type Identifier = string;
/** A change set's story-local reference to an insert. */
export type Ref = string;
/** Milliseconds since the epoch, from the injected clock. */
export type EpochMs = number;

// ---------------------------------------------------------------------------------------------
// States (story-v1 §6; OD-41 D9 as OD-51 I4-Q3 and OD-53 I4-C amend it)

export const FRAME_STATES = ["active", "paused", "stopped", "expired", "breached", "revoked", "closed"] as const;
export type FrameState = (typeof FRAME_STATES)[number];

/** Why a frame is `paused` (story-v1 §11, §7): one pause path for every trigger. */
export const PAUSE_REASONS = ["identity", "build", "policy", "reconciliation", "capture", "vanished", "passphrase", "budget", "own-account"] as const;
export type PauseReason = (typeof PAUSE_REASONS)[number];

export type StoppedBy = "agent" | "person" | "system";

/** One card's way through a step: preview → signature → apply → verify. */
export const STEP_CHAIN = ["drafted", "previewed", "approved", "intent", "posting", "applied", "verified"] as const;
/** The sides a step can end on. `unknown` lasts until `history resolve` settles it. */
export const STEP_SIDES = ["failed", "unknown", "unverified", "void"] as const;
export const STEP_STATES = [...STEP_CHAIN, ...STEP_SIDES] as const;
export type StepState = (typeof STEP_STATES)[number];

/** What the person signs with `story approve <id> --decide <step> --as …` (B-914). */
export const STEP_DECISIONS = ["applied", "failed", "accepted", "rolled-back"] as const;
export type StepDecision = (typeof STEP_DECISIONS)[number];
/** `--decide <row> --as mine|not-mine`: an unexplained change on the person's own account (OD-54 I4-Q17). */
export const ROW_DECISIONS = ["mine", "not-mine"] as const;
export type RowDecision = (typeof ROW_DECISIONS)[number];

// ---------------------------------------------------------------------------------------------
// The frame's scalars (story-v1 §5, §7; OD-41 D2)

export const DATA_CLASSES = ["synthetic", "internal", "confidential"] as const;
export type DataClass = (typeof DATA_CLASSES)[number];
/** Declared at `add`, never verified: an accident guard (OD-45 D15). */
export const ENV_ROLES = ["pdi", "dev", "test", "uat", "staging", "clone"] as const;
export type EnvRole = (typeof ENV_ROLES)[number];
export type AccountKind = "own" | "agent";
/** The one constant cadence of v1; there is no `phase` and never `none` (OD-52 I4-Q6). */
export const CADENCE = "step" as const;
export type Cadence = typeof CADENCE;
/** v1's one channel: the person's signature in their own terminal (OD-53 I4-U9). */
export const CHANNEL = "signature" as const;
export type Channel = typeof CHANNEL;
export const SIGNING_MODES = ["observe-then-sign", "sitting"] as const;
export type SigningMode = (typeof SIGNING_MODES)[number];

/** The frame's budget in OD-51's units (story-v1 §7). */
export interface Budget {
  writeRuns: number;
  records: number;
  scriptPosts: number;
}
export const BUDGET_V1: Readonly<Budget> = { writeRuns: 15, records: 50, scriptPosts: 80 };
/** The frame's life: 8 h, never extended in v1; a story at most 7 days (story-v1 §7). */
export const FRAME_LIFE_MS = 8 * 3_600_000;
export const STORY_LIFE_MS = 7 * 86_400_000;
/** A signed approval's life (OD-41 D1). */
export const APPROVAL_LIFE_MS = 30 * 60_000;
/** A card: one kind, at most 10 operations, 40 lines and 2 KB (OD-42 D3). */
export const CARD_LIMITS = { operations: 10, lines: 40, bytes: 2048 } as const;

/** The counters the budget enforces, folded from the journal (B-922). */
export interface BudgetCounters extends Budget {
  signIns: number;
}

// ---------------------------------------------------------------------------------------------
// Kinds (story-v1 §3; OD-42; OD-51 I4-Q1): the data is B-949's src/story/data/kinds.v1.json

export const KIND_NAMES = [
  "data",
  "config",
  "schema:add-field",
  "logic",
  "tests",
  "code",
  "schema",
  "security-config",
  "baseline",
  "data-to-promote",
  "integration",
  "executors",
  "exercise-scoped",
  "tests:run",
  "raw",
] as const;
export type KindName = (typeof KIND_NAMES)[number];
export type KindStage = "v1" | "s2" | "code-1" | "off";
/** OD-42's R1–R3. */
export type Reversibility = "R1" | "R2" | "R3";
/** What `kindOf` answers beyond a kind: a row the never list holds, or one `kinds.v1` does not know. */
export type KindVerdictName = KindName | "never" | "unknown";

/** The pair a frame names and a card carries. */
export interface KindTable {
  kind: KindName;
  table: Identifier;
}

// ---------------------------------------------------------------------------------------------
// Capture (story-v1 §8; OD-43; OD-52 I4-Q8): four buckets and one label, never `payload`

export const CAPTURE_BUCKETS = ["captured", "elsewhere", "missing", "unexpected"] as const;
export type CaptureBucket = (typeof CAPTURE_BUCKETS)[number];
export const NOT_CAPTURABLE = "notCapturable" as const;
export type CaptureCounts = Record<CaptureBucket | typeof NOT_CAPTURABLE, number>;

// ---------------------------------------------------------------------------------------------
// The signed line and the typed signed objects (story-v1 §5; OD-41 D1; OD-58 I4-Q31)

/** What the person signs. `latencyMs` is kept locally and is part of no signed or exported object. */
export interface SignedLine {
  cardHash: CardHash;
  frameId: FrameId;
  nonce: string;
  approvedAt: IsoTime;
  channel: Channel;
  keyFp: KeyFp;
}
/** The typed objects an approval key signs: the types of `H(type, x)` and `sign` (B-913). */
export const SIGNED_TYPES = ["frame", "frame-event", "approval", "decision"] as const;
export type SignedType = (typeof SIGNED_TYPES)[number];

// ---------------------------------------------------------------------------------------------
// Refusals: the values B-279 reserves in its table (OD-32, OD-41 D2, OD-51…OD-54)

/** `failure: "frame"` and its reasons: B-279's list in src/errors.ts (B-902's six and B-908's). */
export const FRAME_REFUSALS: typeof FRAME_REASONS = FRAME_REASONS;
export type FrameRefusal = FrameReason;
export const PRECONDITION_REFUSALS = [
  "plan",
  "frame",
  "update-set",
  "scope",
  "approval",
  "policy",
  "table-access",
  "production",
  "production-unknown",
  "horizon-unknown",
  "id-collision",
  "not-built",
  "never",
] as const;
export type PreconditionRefusal = (typeof PRECONDITION_REFUSALS)[number];
export const FAILURE_REFUSALS = ["io", "budget", "never", "stopped", "unresolved"] as const;
export type FailureRefusal = (typeof FAILURE_REFUSALS)[number];
/** `precondition: approval` and its reasons (B-914). */
export type ApprovalReason = "expired" | "spent" | "void" | "drift";
/** `precondition: policy` and its reasons (B-966). */
export type PolicyReason = "key" | "changed" | "mode" | "unsupported" | "malformed" | "writes" | "story-only";

/** A typed refusal. `input: card-too-large` exits 64; `busy` is the lease's. */
export type Refusal =
  | { kind: "frame"; reason: FrameRefusal }
  | { kind: "precondition"; reason: PreconditionRefusal; detail?: ApprovalReason | PolicyReason }
  | { kind: "failure"; reason: FailureRefusal }
  | { kind: "input"; reason: "card-too-large" }
  | { kind: "busy" };

// ---------------------------------------------------------------------------------------------
// The journal's event families (story-v1 §5; B-907; OD-44 D13 as amended): ids, counts, lengths, field
// names and hashes only. A line holds no record value on any class.

export const JOURNAL_EVENT_TYPES = [
  "frame",
  "preview",
  "card",
  "approval",
  "intent",
  "posting",
  "outcome",
  "ledger",
  "void",
  "resolved",
  "verify",
  "refresh",
  "stop",
  "pause",
  "resume",
  "decide",
  "budget",
  "close",
  "report",
  "key-replaced",
  "repaired",
] as const;
export type JournalEventType = (typeof JOURNAL_EVENT_TYPES)[number];

export type VoidReason = "refusal" | "failure" | "unknown" | "stop" | "plan" | "expired" | "sitting";
export type OutcomeResult = "applied" | "failed" | "unknown" | "refused" | "aborted";
export type VerifyResult = "verified" | "unverified" | "not-found" | "unexplained";

/**
 * A step's name (FIX-236): its change set's file name without `.json`, the file `changes/<step>.json` in the story's
 * folder, with card.v1's pattern `^[a-z0-9][a-z0-9_-]{0,63}$`. A step exists from its first `card` line, and its name
 * carries its cards one after another: `story preview` takes the name again while none of its cards posted (a posting
 * that the nonce proves refused unspent, or that history resolved `ran: "no"`, did not), so new work after a posting is
 * a new file. The new card voids the name's earlier live cards (a `void` line, `why: "plan"`, before its `card` line),
 * and `story approve` and `story apply` refuse a void card. A card is void while a `void` line follows its latest
 * `card` line, and a `void` line voids for good the card's signatures made before it: a fresh `card` line brings back
 * the card but not them, so only a signature made after that line is checked and spent. The step's state and
 * `--decide <step>` follow its latest card, and its place among the steps is that of its latest `card` line.
 * `story preview` gives the name in its answer and on the card; B-906's fold and the journal lines that name a step
 * read it (`resolved` names its posting's `runId`).
 */
export type StepName = string;

/** What one line carries beyond its envelope, by `type`. */
export type JournalBody =
  | { type: "frame"; frameId: FrameId; revision: number; prevFrameId: FrameId | null; expiresAt: IsoTime; widened: boolean; keyFp: KeyFp }
  | { type: "preview"; step: StepName; runId: string; operations: number; records: number; tables: Identifier[] }
  | { type: "card"; step: StepName; cardHash: CardHash; kind: KindName; operations: number; dependsOn: StepName[] }
  | { type: "approval"; step: StepName; line: SignedLine }
  | { type: "intent"; step: StepName; cardHash: CardHash }
  | { type: "posting"; step: StepName; cardHash: CardHash; runId: string; nonceTag: string; jhBefore: Sha256Hex }
  | {
      type: "outcome";
      step: StepName;
      cardHash: CardHash;
      runId: string;
      result: OutcomeResult;
      operations: number;
      applied: number;
      spent: boolean;
      historyId?: string;
    }
  | { type: "ledger"; step: StepName; cardHash: CardHash; entries: { ref: Ref; op: "insert" | "update" | "remove"; sysId: SysId }[] }
  | { type: "void"; step: StepName; cardHash: CardHash; why: VoidReason }
  | { type: "resolved"; runId: string; ran: "yes" | "no" | "unknown"; applied: number; historyId?: string }
  | { type: "verify"; step: StepName; result: VerifyResult; criteria: { total: number; evidenced: number }; capture: CaptureCounts; historyRows: number }
  | { type: "refresh"; tables: Identifier[]; mode: string }
  | { type: "stop"; by: StoppedBy }
  | { type: "pause"; reason: PauseReason }
  | { type: "resume"; frameId: FrameId; keyFp: KeyFp }
  /** `step`: the step's name for a step decision, the row for a row decision (OD-54 I4-Q17). */
  | { type: "decide"; step: string; as: StepDecision | RowDecision; keyFp: KeyFp; reasonLength: number; reasonHash: Sha256Hex }
  | { type: "budget"; counters: BudgetCounters }
  | { type: "close"; frameId: FrameId }
  | { type: "report"; reserved: null }
  | { type: "key-replaced"; keyFp: KeyFp }
  | { type: "repaired"; atSeq: number; truncatedBytes: number };

/** A journal line as it is written and read: `{v, seq, at, epoch, type, …, prev, h}`. */
export type JournalEvent = JournalBody & {
  v: 1;
  seq: number;
  at: IsoTime;
  epoch: number;
  prev: Sha256Hex;
  h: Sha256Hex;
};

/** The journal's head: the trailer's `jh=` (B-907, B-917). */
export interface JournalHead {
  seq: number;
  h: Sha256Hex;
}

/** `{next, await}`: carried by every story output (story-v1 §5; OD-55 I4-Q18). */
export interface Await {
  who: "person" | "agent" | "none";
  command: string | null;
  why: string;
  until: IsoTime | null;
}

// ---------------------------------------------------------------------------------------------
// The seam (B-919's `CliDeps.story`, set only by tests and the eval harness; no flag, variable or file
// reaches it): types only, so that src/story/** never imports cli.ts

export interface StoryPostRequest {
  kind: "read" | "write";
  instance: string;
  account: string;
  script: string;
  params: Record<string, string>;
  nonce: string;
}
export interface StoryPostResponse {
  sent: boolean;
  ok: boolean;
  /** The script's result document as text, never parsed here. */
  result?: string;
  historyId?: string;
}
export interface StoryTransport {
  post(request: StoryPostRequest): Promise<StoryPostResponse>;
}
export interface StorySigner {
  fingerprint(): Promise<KeyFp>;
  sign(type: SignedType, x: unknown): Promise<string>;
}
export interface StoryPerson {
  readSecret(prompt: string): Promise<string>;
  readLine(prompt: string): Promise<string>;
}
export interface StoryClock {
  now(): EpochMs;
  sleep(ms: number): Promise<void>;
}
export interface StoryDeps {
  transport: StoryTransport;
  signer: StorySigner;
  person: StoryPerson;
  clock: StoryClock;
}

/** What the CLI resolves for a story verb (FIX-235): `src/story/**` reads no environment and no process of its own. */
export interface StoryCliContext {
  /** The CLI's environment (CliDeps.env; tests inject it), never process.env read directly (FIX-081). */
  env: Readonly<Record<string, string | undefined>>;
  /** CliDeps.platform: with it a verb takes B-913's default key folder (`defaultKeyDir`), naming no process. */
  platform: NodeJS.Platform;
  /** The CLI's data folder, absolute: a story's journal and store are below it. */
  dataDir: string;
  /**
   * OD-08's key of the instance a profile names, from the profile's host; an unknown profile is refused (ConfigError). A
   * function, since only the verb's own strict parse chooses the instance: a key resolved from the dispatcher's early
   * read of `-i` could name another's folder (`-cimg` reads as instance `mg` there). `storyPlace` calls it.
   */
  instanceKey(instance: string): string;
  /** The approval key's folder where a test sets it (CliDeps.approvalKeyDir); absent: B-913's pinned default for `platform`. */
  approvalKeyDir?: string;
}

/** Where an instance's stories live: `<dataDir>/stories/<instanceKey>/<storyId>/` (B-907 items 1 and 6). */
export interface StoryPlace {
  dataDir: string;
  instanceKey: string;
}

/** What a story verb receives: the story, the instance, what the CLI resolved and the injected seams. */
export interface StoryContext extends StoryCliContext {
  /**
   * The instance the verb's `-i` names: undefined when it names none, "" when the name is empty or missing, which
   * `storyInstance` (src/story/instance.ts) refuses as every command does (FIX-081).
   */
  instance: string | undefined;
  cwd: string;
  storyId: StoryId | null;
  deps: StoryDeps;
}

/** Every story output starts with `v: 1, command` and carries one `next` and an `await`. */
export interface StoryOutput {
  v: 1;
  command: string;
  ok: boolean;
  story: StoryId | null;
  next: string;
  await: Await;
  [field: string]: unknown;
}

/** One story verb's body: `ai-4-snow story <verb>`; B-919's dispatcher calls it with the verb's own arguments. */
export type StoryCommand = (ctx: StoryContext, args: readonly string[]) => Promise<StoryOutput>;
