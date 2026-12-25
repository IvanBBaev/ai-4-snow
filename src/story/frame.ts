// FRAME (B-908): the frame record `frame.v1`, the signed record of what an agent may attempt in a
// story (story-v1 §5-§7; OD-41 D2, D4, D8; OD-45 D15; OD-51 I4-Q2, I4-Q3; OD-52 I4-Q6, I4-Q9;
// OD-54 I4-Q15; OD-59 I4-Q32; OD-61 E1-SF-1). Pure: no I/O, no clock, no environment. Whoever reads
// a frame (B-915 opens one, B-948's guard admits a write) passes in what it read: the pinned key,
// the profile's policy, the environment, the journal's handles.
//
//   frameId(frame)                     H("frame", the record without its signature)
//   verify(frame, publicKey)           the Ed25519 signature over signedText("frame", …)
//   validateFrame(value, kinds)        the record's shape (schemas/frame.v1.json) and its cross-field
//                                      rules: 8 hours, the story's horizon, the reserved fields, no
//                                      `off` kind, no table of the never list
//   checkFrame(frame, ctx, nowMs)      the typed refusal, or null: the record, the spine's refusals
//                                      (CI, protected, class, account), the role, the kinds, the key
//                                      and signature, the life, the horizon, the revision chain
//   horizon(journal, retention)        min(first opening + 7 days, earliest historyExpires − 24 h,
//                                      earliest rollbackUntil − 48 h), or "unknown"
//   compareRevision(prev, next)        whether the next revision is wider (B-915's `--widen`)
//
// An accident guard, not a security boundary (OD-41 D2): the frame lives on the person's machine.
// The live facts (production, the instance policy, table access, the horizon properties) are read
// and refused by B-969, B-966, B-968 and B-915 through B-915 and B-917, never here.

import { createPublicKey, verify as verifySignature, type KeyObject } from "node:crypto";
import { H, signedText } from "../canon.js";
import { neverRows, isTableMatcher, neverTableTakes } from "../never/index.js";
import { frameCell, isPdiHost, type DataPolicy } from "../policy.js";
import { BUDGET_V1, CADENCE, CHANNEL, FRAME_LIFE_MS, KIND_NAMES, SIGNING_MODES, STORY_LIFE_MS, ENV_ROLES } from "./types.js";
import type {
  AccountKind,
  Budget,
  Channel,
  Cadence,
  DataClass,
  EnvRole,
  EpochMs,
  FrameId,
  FrameRefusal,
  Identifier,
  IsoTime,
  KeyFp,
  KindName,
  KindStage,
  Refusal,
  Sha256Hex,
  SigningMode,
  StoryId,
  SysId,
} from "./types.js";

/** The reasons of `failure: "frame"` (B-279's list in src/errors.ts). */
export type FrameCheckFailure = FrameRefusal;

/** One opening fact of the `platform` block, with its source: the property itself or the family's recorded default. */
export interface FrameFact {
  /** For the two horizon properties: the retention in whole days, as the property or the family default gives it; null when it did not resolve. */
  value: string | null;
  source: "property" | "default";
}

/** An `x-` extension slot: bounded scalars only, signed and informational; v1 decides nothing on them. */
export type FrameExtension = string | number | boolean | null;

/** The frame without its signature: what `frameId` hashes and the signature covers, `reserved` and the `x-` slots included. */
export interface UnsignedFrame {
  v: 1;
  story: StoryId;
  /** Random per story; the input of the insert ids, the same in every revision. */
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
  /** The story's horizon as the opening computed it: no revision passes it. */
  storyExpiresAt: IsoTime;
  neverVersion: number;
  keyFp: KeyFp;
  policyHash: Sha256Hex;
  planHash: Sha256Hex;
  platform: { historyExpires: FrameFact; rollbackUntil: FrameFact; [fact: string]: FrameFact };
  /** Informational; never decides. */
  info?: {
    git?: string;
    ticket?: string;
    approver?: string;
    harness?: string;
    model?: string;
    refreshMode?: string;
    rowCap?: number;
    attestation?: string;
    [extension: `x-${string}`]: FrameExtension | undefined;
  };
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

/**
 * kinds.v1 (B-949): a kind's stage (`off` kinds never enter a frame; only `v1` kinds are enabled in
 * v1; B-938 adds its switches here) and whether its rows pair a table with a kind.
 */
export interface KindStages {
  kindStage(kind: KindName): KindStage;
  /** True only for a `{kind, table}` pair kinds.v1's rows give. */
  allows(kind: KindName, table: Identifier): boolean;
}

/** What B-965's `kindsFor(role)` answers: `"frame"` (every kind the frame allows) or the kinds the role allows, and what it requires. */
export interface RoleKinds {
  kinds: "frame" | readonly string[];
  requires: readonly string[];
}

/** A write run's handles as the journal keeps them (B-028): a date, or "unknown" when the run could not read it. */
export interface RunHandles {
  startedAt: IsoTime;
  historyExpires: IsoTime | "unknown";
  rollbackUntil: IsoTime | "unknown";
}

/** What `horizon()` reads of the story's journal (B-907 folds it). */
export interface HorizonJournal {
  /** The first revision's `openedAt`. */
  firstOpenedAt: IsoTime;
  handles: readonly RunHandles[];
}

/** The frame's retention for the two horizon properties: its `platform` block. */
export type Retention = Pick<UnsignedFrame["platform"], "historyExpires" | "rollbackUntil">;

/** What the frame is checked for: a write or a read of the agent, or the CLI's own reconciliation read. */
export type FramePurpose = "write" | "read" | "reconcile";

/** What a caller passes to `checkFrame`: every fact it read, nothing the check reads itself. */
export interface FrameContext {
  purpose: FramePurpose;
  /**
   * `fake` only for the fake transport that a test or the eval harness injects through
   * `main(argv, io, deps)` (B-919's seam), never from argv, the environment or a file.
   */
  transport: "real" | "fake";
  /** The CLI's environment as injected (`CI`, `GITHUB_ACTIONS`). */
  env: Readonly<Record<string, string | undefined>>;
  /** The pinned approval key (B-913). A test key verifies only against the fake transport; only `test: false` marks a real key. */
  key: { keyFp: KeyFp; publicKey: string | KeyObject; test: boolean };
  /** The profile as it is declared now (B-271, B-924). */
  profile: { name: string; role: EnvRole | null; account: AccountKind | null; singleUser: boolean; userShared: boolean };
  /** The profile's class policy in force (B-229's dataPolicy with the live signals). */
  policy: DataPolicy;
  /** B-965's table: the kinds an environment role allows. */
  roleKinds(role: EnvRole): RoleKinds;
  /** The role's requirements that hold now (`notifications-off`, `authorisation-record`). */
  met: readonly string[];
  /** kinds.v1 (B-949). */
  kinds: KindStages;
  /** The journal's handles and the story's first opening (B-907). */
  journal: HorizonJournal;
  /** The revision before this one, when there is one, and whether this one was opened with `--widen` (B-915). */
  previous?: { frame: Frame; widened: boolean };
  /** True once the frame is closed: nothing passes, the reconciliation read neither. Any value but false or absent counts as closed. */
  closed?: boolean;
}

/** One problem of a frame record, with the refusal it maps to. */
export interface FrameProblem {
  reason: "invalid" | "unsigned" | "reserved" | "cadence" | "kind-off" | "never";
  message: string;
}

export type FrameValidation = { ok: true; frame: Frame } | { ok: false; problems: FrameProblem[] };

/** Whether a revision is wider than the one before it, and why. */
export interface RevisionComparison {
  wider: boolean;
  reasons: string[];
}

export interface FrameApi {
  /** `H("frame", the record without its signature)`. */
  frameId(frame: UnsignedFrame | Frame): FrameId;
  /** Verifies the signature against the pinned key. */
  verify(frame: Frame, publicKey: string | KeyObject): boolean;
  /** The record's shape and its cross-field rules; every problem, or the frame. */
  validateFrame(value: unknown, kinds: KindStages): FrameValidation;
  /** The typed refusal, or `null` when the frame admits the purpose now. */
  checkFrame(frame: Frame, ctx: FrameContext, nowMs: number): Refusal | null;
  /** The story's horizon in epoch milliseconds, or "unknown" when a retention it needs does not resolve. */
  horizon(journal: HorizonJournal, retention: Retention): EpochMs | "unknown";
  /** A new table or kind or a higher budget makes the next revision wider. */
  compareRevision(prev: UnsignedFrame, next: UnsignedFrame): RevisionComparison;
}

// ---------------------------------------------------------------------------------------------
// Limits (bounded reads: a frame is small, and every list in it is capped, failing closed)

const MAX_TABLES_PER_KIND = 64;
const MAX_FACTS = 32;
const MAX_EXTENSIONS = 32;
/** The handles one `horizon()` reads: far above a story's budget; more is "unknown". */
export const MAX_HANDLES = 10_000;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
/** OD-52 I4-Q9: the earliest `historyExpires` − 24 h and the earliest `rollbackUntil` − 48 h. */
const HISTORY_MARGIN_MS = 24 * HOUR_MS;
const ROLLBACK_MARGIN_MS = 48 * HOUR_MS;
/** A retention is a whole number of days (B-028's rule). */
const DAYS = /^[1-9][0-9]{0,3}$/;

const STORY_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const STORY_UID = /^[A-Za-z0-9_-]{16,64}$/;
const SHA = /^[0-9a-f]{64}$/;
const SYS_ID = /^[0-9a-f]{32}$/;
const IDENTIFIER = /^[a-z][a-z0-9_]{0,79}$/;
const TIME = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{3})?Z$/;
const INSTANCE_KEY = /^_?[a-z0-9][a-z0-9-]{0,39}$/;
const HOST = /^[a-z0-9][a-z0-9.-]{0,252}$/;
const BUILD = /^[A-Za-z0-9._ -]{1,80}$/;
const PROFILE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const USER = /^[A-Za-z0-9._@-]{1,100}$/;
const KEY_FP = /^[A-Za-z0-9:+/=_-]{8,128}$/;
const PROVIDER = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const SIGNATURE = /^[A-Za-z0-9+/]+={0,2}$/;
const EXTENSION = /^x-[a-z0-9-]{1,40}$/;
const FACT_NAME = /^[A-Za-z0-9_.-]{1,80}$/;

const TOP_KEYS: ReadonlySet<string> = new Set([
  "v",
  "story",
  "storyUid",
  "revision",
  "prevFrameId",
  "instance",
  "profile",
  "account",
  "user",
  "class",
  "envRole",
  "application",
  "updateSet",
  "kinds",
  "channels",
  "budget",
  "cadence",
  "signing",
  "openedAt",
  "expiresAt",
  "storyExpiresAt",
  "neverVersion",
  "keyFp",
  "policyHash",
  "planHash",
  "platform",
  "info",
  "authId",
  "provider",
  "ticketDigest",
  "reserved",
  "signature",
]);
const INFO_TEXT: Readonly<Record<string, number>> = { git: 200, ticket: 100, approver: 100, harness: 100, model: 100, refreshMode: 40, attestation: 200 };
const KINDS: ReadonlySet<string> = new Set(KIND_NAMES);
const CLASSES: ReadonlySet<string> = new Set(["synthetic", "internal", "confidential"]);
const ROLES: ReadonlySet<string> = new Set(ENV_ROLES);
const SIGNINGS: ReadonlySet<string> = new Set(SIGNING_MODES);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value) as object | null);
const own = (record: Record<string, unknown>, key: string): boolean => Object.prototype.hasOwnProperty.call(record, key);
const matches = (pattern: RegExp, value: unknown): value is string => typeof value === "string" && pattern.test(value);
const isInt = (value: unknown, min: number, max: number = Number.MAX_SAFE_INTEGER): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && !Object.is(value, -0) && value >= min && value <= max;

/** A UTC time of the frame's form that names a real instant (no 31 February); its epoch milliseconds, or undefined. */
function parseTime(value: unknown): EpochMs | undefined {
  if (!matches(TIME, value)) return undefined;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return undefined;
  const iso = new Date(ms).toISOString();
  return iso === (value.length === 20 ? `${value.slice(0, 19)}.000Z` : value) ? ms : undefined;
}

/** A retention fact's whole days, or undefined when it did not resolve. */
function retentionDays(fact: FrameFact | undefined): number | undefined {
  const value = fact?.value;
  return typeof value === "string" && DAYS.test(value) ? Number(value) : undefined;
}

// ---------------------------------------------------------------------------------------------
// The id and the signature

function unsignedOf(frame: UnsignedFrame | Frame): UnsignedFrame {
  const { signature: _signature, ...rest } = frame as Frame;
  return rest;
}

export const frameId: FrameApi["frameId"] = (frame) => H("frame", unsignedOf(frame));

/** Ed25519 over `"ai4snow/frame/v1\n" + canon(the record without its signature)` (B-913's typed signing); false for any other key or a bad signature. */
export const verify: FrameApi["verify"] = (frame, publicKey) => {
  try {
    if (!isRecord(frame) || !matches(SIGNATURE, frame.signature) || frame.signature.length > 512) return false;
    const key = typeof publicKey === "string" ? createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" }) : publicKey;
    if (key.type !== "public" || key.asymmetricKeyType !== "ed25519") return false;
    const signature = Buffer.from(frame.signature, "base64");
    if (signature.length !== 64 || signature.toString("base64") !== frame.signature) return false;
    return verifySignature(null, Buffer.from(signedText("frame", unsignedOf(frame)), "utf8"), key, signature);
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------------------------------------
// The validator

function problem(out: FrameProblem[], reason: FrameProblem["reason"], message: string): void {
  out.push({ reason, message });
}

function closed(out: FrameProblem[], record: Record<string, unknown>, allowed: ReadonlySet<string>, where: string, extensions = false): void {
  let count = 0;
  for (const key of Object.keys(record)) {
    if (allowed.has(key)) continue;
    if (extensions && EXTENSION.test(key)) {
      count += 1;
      const value = record[key];
      if (!(value === null || typeof value === "boolean" || isInt(value, Number.MIN_SAFE_INTEGER) || (typeof value === "string" && value.length <= 200)))
        problem(out, "invalid", `${where}${key} is not a bounded scalar`);
      continue;
    }
    problem(out, "invalid", `${where} has an unknown field "${key}"`);
  }
  if (count > MAX_EXTENSIONS) problem(out, "invalid", `${where} has more than ${MAX_EXTENSIONS} x- slots`);
}

function field(out: FrameProblem[], record: Record<string, unknown>, key: string, ok: (value: unknown) => boolean, where = ""): void {
  if (!own(record, key)) problem(out, "invalid", `${where}${key} is missing`);
  else if (!ok(record[key])) problem(out, "invalid", `${where}${key} is not valid`);
}

/**
 * The never list's table patterns that apply in a frame (B-019 v1; every op, with or without fields: fail closed), but a
 * family's documented tables of other data (`except`, FIX-154). A frame names tables, not records: a record matcher's
 * named records are judged where a frame's script is, by the analyzer.
 */
function neverTable(table: string): string | undefined {
  for (const row of neverRows({ frame: true }))
    for (const matcher of row.match) if (isTableMatcher(matcher) && neverTableTakes(matcher, table) !== undefined) return row.id;
  return undefined;
}

/** kinds.v1's stage, or undefined when the lookup throws (B-949 not built: the frame refuses). */
function stageOf(kinds: KindStages, kind: KindName): KindStage | undefined {
  try {
    return kinds.kindStage(kind);
  } catch {
    return undefined;
  }
}

function pairAllowed(kinds: KindStages, kind: KindName, table: Identifier): boolean {
  try {
    return kinds.allows(kind, table) === true;
  } catch {
    return false;
  }
}

function validateKinds(out: FrameProblem[], record: Record<string, unknown>, kinds: KindStages): void {
  const value = record.kinds;
  if (!own(record, "kinds")) return problem(out, "invalid", "kinds is missing");
  if (!isRecord(value) || Object.keys(value).length === 0) return problem(out, "invalid", "kinds names no kind");
  for (const [kind, tables] of Object.entries(value)) {
    if (!KINDS.has(kind)) {
      problem(out, "invalid", `kinds names an unknown kind`);
      continue;
    }
    const stage = stageOf(kinds, kind as KindName);
    if (stage === "off") problem(out, "kind-off", `the kind ${kind} is off in kinds.v1`);
    else if (stage !== "v1" && stage !== "s2" && stage !== "code-1") problem(out, "kind-off", `kinds.v1 gives no stage for the kind ${kind}`);
    if (!Array.isArray(tables) || tables.length > MAX_TABLES_PER_KIND || !tables.every((table) => matches(IDENTIFIER, table))) {
      problem(out, "invalid", `the tables of the kind ${kind} are not a list of up to ${MAX_TABLES_PER_KIND} table names`);
      continue;
    }
    if (new Set(tables).size !== tables.length) problem(out, "invalid", `the kind ${kind} names a table twice`);
    for (const table of tables as string[]) {
      const row = neverTable(table);
      if (row) problem(out, "never", `the table ${table} of the kind ${kind} is on the never list (${row})`);
      else if (!pairAllowed(kinds, kind as KindName, table)) problem(out, "kind-off", `kinds.v1 gives no pair ${kind} ${table}`);
    }
  }
}

function validateFacts(out: FrameProblem[], record: Record<string, unknown>): void {
  const platform = record.platform;
  if (!own(record, "platform")) return problem(out, "invalid", "platform is missing");
  if (!isRecord(platform)) return problem(out, "invalid", "platform is not an object");
  const names = Object.keys(platform);
  if (names.length > MAX_FACTS) problem(out, "invalid", `platform holds more than ${MAX_FACTS} facts`);
  for (const name of ["historyExpires", "rollbackUntil"]) if (!own(platform, name)) problem(out, "invalid", `platform.${name} is missing`);
  for (const name of names) {
    const fact = platform[name];
    const good =
      FACT_NAME.test(name) &&
      isRecord(fact) &&
      Object.keys(fact).length === 2 &&
      own(fact, "value") &&
      own(fact, "source") &&
      (fact.value === null || (typeof fact.value === "string" && fact.value.length <= 200)) &&
      (fact.source === "property" || fact.source === "default");
    if (!good) problem(out, "invalid", `platform.${FACT_NAME.test(name) ? name : "?"} is not a fact {value, source}`);
  }
}

function validateInfo(out: FrameProblem[], record: Record<string, unknown>): void {
  if (!own(record, "info")) return;
  const info = record.info;
  if (!isRecord(info)) return problem(out, "invalid", "info is not an object");
  closed(out, info, new Set([...Object.keys(INFO_TEXT), "rowCap"]), "info.", true);
  for (const [key, max] of Object.entries(INFO_TEXT))
    if (own(info, key) && !(typeof info[key] === "string" && (info[key] as string).length <= max)) problem(out, "invalid", `info.${key} is not valid`);
  if (own(info, "rowCap") && !isInt(info.rowCap, 0)) problem(out, "invalid", "info.rowCap is not valid");
}

/**
 * The record's shape, as schemas/frame.v1.json states it (closed objects, every pattern and bound),
 * and what the schema cannot say: `expiresAt` within 8 hours of `openedAt` and not past
 * `storyExpiresAt`; a first revision's horizon within 7 days of its opening and its chain empty;
 * every reserved field null (`reserved`); `cadence: step` (`cadence`); no kind that kinds.v1 has
 * `off` (`kind-off`); no table the never list names, in any operation (`never`); a signature
 * present (`unsigned`). Never throws.
 */
export const validateFrame: FrameApi["validateFrame"] = (value, kinds) => {
  const out: FrameProblem[] = [];
  if (!isRecord(value)) return { ok: false, problems: [{ reason: "invalid", message: "the frame is not a JSON object" }] };
  closed(out, value, TOP_KEYS, "the frame", true);
  field(out, value, "v", (v) => v === 1);
  field(out, value, "story", (v) => matches(STORY_ID, v));
  field(out, value, "storyUid", (v) => matches(STORY_UID, v));
  field(out, value, "revision", (v) => isInt(v, 1));
  field(out, value, "prevFrameId", (v) => v === null || matches(SHA, v));
  if (!own(value, "instance")) problem(out, "invalid", "instance is missing");
  else if (!isRecord(value.instance)) problem(out, "invalid", "instance is not an object");
  else {
    const instance = value.instance;
    closed(out, instance, new Set(["key", "host", "instanceId", "build"]), "instance");
    field(out, instance, "key", (v) => matches(INSTANCE_KEY, v), "instance.");
    field(out, instance, "host", (v) => matches(HOST, v), "instance.");
    field(out, instance, "instanceId", (v) => matches(SYS_ID, v), "instance.");
    field(out, instance, "build", (v) => matches(BUILD, v), "instance.");
  }
  field(out, value, "profile", (v) => matches(PROFILE, v));
  field(out, value, "account", (v) => v === "own" || v === "agent");
  field(out, value, "user", (v) => matches(USER, v));
  field(out, value, "class", (v) => typeof v === "string" && CLASSES.has(v));
  field(out, value, "envRole", (v) => typeof v === "string" && ROLES.has(v));
  field(out, value, "application", (v) => matches(SYS_ID, v));
  field(out, value, "updateSet", (v) => matches(SYS_ID, v));
  validateKinds(out, value, kinds);
  field(out, value, "channels", (v) => isRecord(v) && Object.entries(v).every(([kind, channel]) => KINDS.has(kind) && channel === CHANNEL));
  if (!own(value, "budget")) problem(out, "invalid", "budget is missing");
  else if (!isRecord(value.budget)) problem(out, "invalid", "budget is not an object");
  else {
    const budget = value.budget;
    closed(out, budget, new Set(["writeRuns", "records", "scriptPosts"]), "budget");
    for (const key of ["writeRuns", "records", "scriptPosts"] as const) field(out, budget, key, (v) => isInt(v, 0, BUDGET_V1[key]), "budget.");
  }
  if (!own(value, "cadence")) problem(out, "invalid", "cadence is missing");
  else if (value.cadence !== CADENCE) problem(out, "cadence", "the cadence is not step");
  field(out, value, "signing", (v) => typeof v === "string" && SIGNINGS.has(v));
  for (const key of ["openedAt", "expiresAt", "storyExpiresAt"]) field(out, value, key, (v) => parseTime(v) !== undefined);
  field(out, value, "neverVersion", (v) => isInt(v, 0));
  field(out, value, "keyFp", (v) => matches(KEY_FP, v));
  field(out, value, "policyHash", (v) => matches(SHA, v));
  field(out, value, "planHash", (v) => matches(SHA, v));
  validateFacts(out, value);
  validateInfo(out, value);
  // The reserved fields: a well-formed non-null value is `reserved`, a malformed one invalid.
  const reservedField = (key: string, form: (v: unknown) => boolean): void => {
    if (!own(value, key)) problem(out, "invalid", `${key} is missing`);
    else if (value[key] !== null) problem(out, form(value[key]) ? "reserved" : "invalid", `${key} is reserved and must be null in v1`);
  };
  reservedField("authId", (v) => matches(SYS_ID, v));
  reservedField("provider", (v) => matches(PROVIDER, v));
  reservedField("ticketDigest", (v) => matches(SHA, v));
  if (!own(value, "reserved")) problem(out, "invalid", "reserved is missing");
  else if (!isRecord(value.reserved)) problem(out, "invalid", "reserved is not an object");
  else {
    const reserved = value.reserved;
    closed(out, reserved, new Set(["delivery", "extension"]), "reserved");
    for (const key of ["delivery", "extension"]) {
      if (!own(reserved, key)) problem(out, "invalid", `reserved.${key} is missing`);
      else if (reserved[key] !== null) problem(out, "reserved", `reserved.${key} is reserved and must be null in v1`);
    }
  }
  if (!own(value, "signature") || value.signature === "") problem(out, "unsigned", "the frame carries no signature");
  else if (!(matches(SIGNATURE, value.signature) && value.signature.length <= 512)) problem(out, "invalid", "the signature is not base64");
  // Cross-field rules (OD-52 I4-Q9): 8 hours, never past the story's horizon.
  const opened = parseTime(value.openedAt);
  const expires = parseTime(value.expiresAt);
  const story = parseTime(value.storyExpiresAt);
  if (opened !== undefined && expires !== undefined) {
    if (expires <= opened) problem(out, "invalid", "expiresAt is not after openedAt");
    if (expires > opened + FRAME_LIFE_MS) problem(out, "invalid", "expiresAt is more than 8 hours after openedAt");
  }
  if (expires !== undefined && story !== undefined && expires > story) problem(out, "invalid", "expiresAt is past storyExpiresAt");
  if (value.revision === 1) {
    if (value.prevFrameId !== null) problem(out, "invalid", "the first revision names a previous one");
    if (opened !== undefined && story !== undefined && story > opened + STORY_LIFE_MS)
      problem(out, "invalid", "storyExpiresAt is more than 7 days after the first opening");
  } else if (isInt(value.revision, 2) && value.prevFrameId === null) problem(out, "invalid", "a later revision names no previous one");
  return out.length > 0 ? { ok: false, problems: out } : { ok: true, frame: value as unknown as Frame };
};

// ---------------------------------------------------------------------------------------------
// The horizon

/**
 * min(the story's first opening + 7 days, the earliest `historyExpires` − 24 h, the earliest
 * `rollbackUntil` − 48 h) over the journal's handles (OD-52 I4-Q9). A handle that reads "unknown"
 * takes its run's start plus the frame's retention for that property (the property's value, or the
 * family's recorded default; OD-61 E1-SF-1). "unknown" when either retention does not resolve (B-915
 * refuses `precondition: horizon-unknown`), when a date does not parse, or past MAX_HANDLES.
 */
export const horizon: FrameApi["horizon"] = (journal, retention) => {
  const first = parseTime(journal?.firstOpenedAt);
  const historyDays = retentionDays(retention?.historyExpires);
  const rollbackDays = retentionDays(retention?.rollbackUntil);
  if (first === undefined || historyDays === undefined || rollbackDays === undefined) return "unknown";
  const handles = journal.handles;
  if (!Array.isArray(handles) || handles.length > MAX_HANDLES) return "unknown";
  let bound = first + STORY_LIFE_MS;
  for (const handle of handles) {
    const started = parseTime(handle?.startedAt);
    if (started === undefined) return "unknown";
    const date = (read: unknown, days: number): EpochMs | undefined => (read === "unknown" ? started + days * DAY_MS : parseTime(read));
    const history = date(handle.historyExpires, historyDays);
    const rollback = date(handle.rollbackUntil, rollbackDays);
    if (history === undefined || rollback === undefined) return "unknown";
    bound = Math.min(bound, history - HISTORY_MARGIN_MS, rollback - ROLLBACK_MARGIN_MS);
  }
  return bound;
};

// ---------------------------------------------------------------------------------------------
// Revisions

/** Wider: a kind the previous revision did not name, a table it did not name for that kind, or a higher budget counter. */
export const compareRevision: FrameApi["compareRevision"] = (prev, next) => {
  const reasons: string[] = [];
  for (const [kind, tables] of Object.entries(next.kinds) as [KindName, Identifier[]][]) {
    const before = prev.kinds[kind];
    if (!before) {
      reasons.push(`a new kind: ${kind}`);
      continue;
    }
    for (const table of tables) if (!before.includes(table)) reasons.push(`a new table: ${kind} ${table}`);
  }
  for (const key of ["writeRuns", "records", "scriptPosts"] as const)
    if (next.budget[key] > prev.budget[key]) reasons.push(`a higher budget: ${key} ${prev.budget[key]} → ${next.budget[key]}`);
  return { wider: reasons.length > 0, reasons };
};

// ---------------------------------------------------------------------------------------------
// The check

const frameRefusal = (reason: FrameRefusal): Refusal => ({ kind: "frame", reason });
const invalidFrame: Refusal = { kind: "precondition", reason: "frame" };

/** `CI` or `GITHUB_ACTIONS` set to any non-empty value: the frame refuses (R-24 as OD-41 D2 amends it; fail closed, unlike `run`'s check). */
const underCi = (env: FrameContext["env"]): boolean => ["CI", "GITHUB_ACTIONS"].some((name) => (env[name] ?? "") !== "");

/** The record's problems as one refusal: a broken shape first, then the specific reasons. */
function recordRefusal(problems: readonly FrameProblem[]): Refusal {
  const has = (reason: FrameProblem["reason"]): boolean => problems.some((p) => p.reason === reason);
  if (has("invalid")) return invalidFrame;
  if (has("unsigned")) return frameRefusal("unsigned");
  if (has("reserved")) return frameRefusal("reserved");
  if (has("never")) return { kind: "precondition", reason: "never" };
  if (has("cadence")) return frameRefusal("cadence");
  return frameRefusal("kind-not-enabled");
}

/** The environment role (OD-45 D15, B-965): declared at `add`, the frame's, and every kind of the frame allowed by it with its requirements met. */
function roleAdmits(frame: Frame, ctx: FrameContext): boolean {
  if (ctx.profile.role !== frame.envRole) return false;
  // `pdi` is B-229's host pattern (B-965): a declared PDI on another host is not one.
  if (frame.envRole === "pdi" && !isPdiHost(frame.instance.host)) return false;
  // The policy's role (B-271's `add --env`, which has no `pdi`) says the same: `undeclared` for a PDI.
  if (ctx.policy.role !== (frame.envRole === "pdi" ? "undeclared" : frame.envRole)) return false;
  let answer: RoleKinds;
  try {
    answer = ctx.roleKinds(frame.envRole);
  } catch {
    return false; // the table cannot answer: the frame refuses
  }
  if (answer.requires.some((requirement) => !ctx.met.includes(requirement))) return false;
  if (answer.kinds === "frame") return true;
  const allowed = answer.kinds;
  return Object.keys(frame.kinds).every((kind) => allowed.includes(kind));
}

/**
 * The account (OD-41 D8, B-924): the profile's declared one; one's own only on a single-user
 * `synthetic` PDI (the role `pdi` and a PDI host, policy.ts's isPdiHost); an agent account no
 * other profile shares.
 */
function accountAdmits(frame: Frame, ctx: FrameContext): boolean {
  if (ctx.profile.account !== frame.account) return false;
  if (frame.account === "own")
    return frame.class === "synthetic" && frame.envRole === "pdi" && isPdiHost(frame.instance.host) && ctx.profile.singleUser === true;
  return !ctx.profile.userShared;
}

/**
 * The revision chain (B-915): a valid previous revision of the same story, the next number, its id,
 * a horizon it never passes, and the same instance, profile, account, user, class, role,
 * application and update set; wider only with `--widen`. A previous revision signed with the pinned
 * key must verify; one signed with a replaced key (B-915's `key-replaced`) cannot be checked here,
 * so the revision after it counts as wider.
 */
function revisionRefusal(frame: Frame, ctx: FrameContext): Refusal | null {
  const previous = ctx.previous;
  if (!previous) return frame.revision === 1 ? null : invalidFrame;
  const prev = previous.frame;
  if (!validateFrame(prev, ctx.kinds).ok) return invalidFrame;
  const sameKey = prev.keyFp === ctx.key.keyFp;
  if (sameKey && !verify(prev, ctx.key.publicKey)) return invalidFrame;
  const linked =
    prev.story === frame.story &&
    prev.storyUid === frame.storyUid &&
    frame.revision === prev.revision + 1 &&
    frame.prevFrameId === frameId(prev) &&
    prev.instance.key === frame.instance.key &&
    prev.instance.host === frame.instance.host &&
    prev.instance.instanceId === frame.instance.instanceId &&
    prev.profile === frame.profile &&
    prev.account === frame.account &&
    prev.user === frame.user &&
    prev.class === frame.class &&
    prev.envRole === frame.envRole &&
    prev.application === frame.application &&
    prev.updateSet === frame.updateSet &&
    (parseTime(frame.storyExpiresAt) ?? Infinity) <= (parseTime(prev.storyExpiresAt) ?? -Infinity);
  if (!linked) return invalidFrame;
  return (!sameKey || compareRevision(prev, frame).wider) && !previous.widened ? frameRefusal("widen-needed") : null;
}

/**
 * The typed refusal for `ctx.purpose` at `nowMs`, or null. In order: the record (validateFrame);
 * CI with a real transport; a protected profile; the class (every class but `synthetic`, and a
 * profile class in force other than the frame's, as policy.ts's frameCell); the profile and its
 * account; the environment role; every kind enabled (stage `v1`); the key (a frame of another key,
 * or a test key with a real transport, is `wrong-key`) and the signature (`unsigned`); the
 * revision chain; the horizon (`horizon`, or `precondition: horizon-unknown`), then the life
 * (before `openedAt` the frame is not open, from `expiresAt` it is `expired`). From expiry, and past
 * the horizon (an unknown one included), only the CLI's reconciliation read passes, until the
 * frame is closed. `closed` other than false or absent is closed; a key not marked `test: false`
 * is a test key.
 */
export const checkFrame: FrameApi["checkFrame"] = (frame, ctx, nowMs) => {
  if (ctx.closed !== undefined && ctx.closed !== false) return frameRefusal("expired");
  const record = validateFrame(frame, ctx.kinds);
  if (!record.ok) return recordRefusal(record.problems);
  if (underCi(ctx.env) && ctx.transport !== "fake") return frameRefusal("ci");
  const cell = frameCell(ctx.policy);
  if (!cell.on && cell.refusal.failure === "protected") return frameRefusal("protected");
  if (!cell.on || frame.class !== "synthetic" || ctx.policy.dataClass !== frame.class) return frameRefusal("class-not-enabled");
  if (ctx.profile.name !== frame.profile) return invalidFrame;
  if (!accountAdmits(frame, ctx)) return frameRefusal("account");
  if (!roleAdmits(frame, ctx)) return frameRefusal("env-role");
  for (const kind of Object.keys(frame.kinds) as KindName[]) if (stageOf(ctx.kinds, kind) !== "v1") return frameRefusal("kind-not-enabled");
  if (ctx.key.keyFp !== frame.keyFp || (ctx.key.test !== false && ctx.transport !== "fake")) return frameRefusal("wrong-key");
  if (!verify(frame, ctx.key.publicKey)) return frameRefusal("unsigned");
  const chain = revisionRefusal(frame, ctx);
  if (chain) return chain;
  if (!Number.isFinite(nowMs)) return invalidFrame;
  const opened = parseTime(frame.openedAt) as EpochMs;
  const expires = parseTime(frame.expiresAt) as EpochMs;
  if (nowMs < opened) return invalidFrame;
  // The journal's first opening: this frame's own for a first revision, never after a later one's.
  const first = parseTime(ctx.journal.firstOpenedAt);
  if (first === undefined || (frame.revision === 1 ? first !== opened : first > opened)) return invalidFrame;
  const reconcile = ctx.purpose === "reconcile";
  // The reconciliation read passes an unknown horizon too: it is the read that settles the journal.
  const bound = horizon(ctx.journal, frame.platform);
  if (bound === "unknown") return reconcile ? null : { kind: "precondition", reason: "horizon-unknown" };
  const story = parseTime(frame.storyExpiresAt) as EpochMs;
  if (nowMs >= Math.min(bound, story) && !reconcile) return frameRefusal("horizon");
  if (nowMs >= expires && !reconcile) return frameRefusal("expired");
  return null;
};
