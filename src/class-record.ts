// The confirmed data class of a profile and the raise that follows it (B-271; OD-31 C6, C13).
//
//   <data>/state/<profile>/class.json   what a person confirmed, the class the local stores were
//                                       last swept for, and the record of a raise under way
//
// The profile's SN_DATA_CLASS is what a person declares; a hand edit cannot lower it: the class in
// force is the higher of the declared and the confirmed one, raised to `confidential` by a suspected
// clone (the instance's identity marks differ from the confirmed ones) until a person confirms the class
// and role again (`class -i <name> --lower`), and by a production flag while the confirmed instance says
// it is production, also over a lower class a person confirmed (OD-46, FIX-263): the confirmation only
// spares the warning at each run. A profile that has no record
// yet (one from before B-271, or written by hand) gets its declared class recorded by the next asking
// command, and a class that a person raised in the profile is the confirmed one from the next asking
// command on.
//
// A raise removes from the stores what the new class does not allow (src/stores.ts). The record names
// the raise, with the counts per store, before the first deletion and after each store, so an
// interrupted raise goes on at the next asking command; then the journal gets one line with the
// counts. A raise that could not cover a path stays open, and each asking command tries that path
// again, and only that path: what was kept since is kept under the new class.
//
// The record is read only as a regular file of the expected form; a file that is there and reads as
// anything else makes the class in force `confidential` (fail closed), as a suspected clone does.

import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import path from "node:path";
import { errnoCode } from "./fs/errors.js";
import { writeFileAtomic } from "./fs/atomic.js";
import { mkdirPrivate } from "./fs/dirs.js";
import { NOFOLLOW } from "./fs/ops.js";
import { acquireLock, type Lock, type LockOptions } from "./lock.js";
import { STATE_DIR } from "./keys.js";
import { recordOn, type AuthRecord } from "./mandate.js";
import {
  cloneDecision,
  DATA_CLASSES,
  dataPolicy,
  ENVIRONMENT_ROLES,
  isDataClass,
  type ClassFloor,
  type CloneSignal,
  type DataClass,
  type DataPolicy,
  type EnvironmentRole,
  type IdentityMarks,
  type Signal,
} from "./policy.js";
import { pathKey, STORES, sweepInstance, sweepPlan, type StoreId, type SweepReceipt, type SweepSkip } from "./stores.js";

export const CLASS_FILE = "class.json";
const RECORD_VERSION = 1;
/** class.json is at most this long. */
const RECORD_MAX_BYTES = 256 * 1024;
/** The record and a journal line list at most this many paths a raise could not cover. */
export const RAISE_SKIPPED_MAX = 20;

/** Why the class went up: the profile declares a higher one, a suspected clone, or the instance's production flag. */
export type RaiseReason = "profile" | "clone" | "production";
const RAISE_REASONS: readonly RaiseReason[] = ["profile", "clone", "production"];

export interface RaiseStore {
  store: StoreId;
  files: number;
  bytes: number;
  /** Swept: until then the counts are what the raise will remove. */
  done: boolean;
}

/** The durable receipt of one raise. */
export interface RaiseRecord {
  /** The id of its journal line. */
  id: string;
  at: string;
  from: DataClass;
  to: DataClass;
  why: RaiseReason[];
  stores: RaiseStore[];
  /** What no attempt could cover yet; the raise stays open while there is any. */
  skipped?: RaiseSkip[];
}

/** A path a raise could not cover; one in a working folder with that folder, as the next command may run in another. */
export type RaiseSkip = SweepSkip & { folder?: string };

export interface CloneRecord {
  at: string;
  signals: CloneSignal[];
  /** What the instance reported: the marks a person confirms. */
  marks: IdentityMarks;
}

export interface ClassRecord {
  v: typeof RECORD_VERSION;
  /** The class a person confirmed last. */
  dataClass: DataClass;
  role: EnvironmentRole;
  confirmedAt: string;
  /** How: at `add`, by the profile a command found without a record, or by `class --lower`. */
  confirmedBy: "add" | "profile" | "class";
  /** The class the local stores were last swept for. */
  applied: DataClass;
  /** The identity the confirmation is about, from the first run after it. */
  marks?: IdentityMarks;
  clone?: CloneRecord;
  /** When a run read the production property as true, which a person has not confirmed since. */
  production?: string;
  /**
   * A person confirmed the class of an instance that says it is production: later runs that read it again warn of
   * nothing, but the class in force stays at least `confidential` (OD-46, FIX-263) until a run of the confirmed
   * instance reads `false`, which drops this.
   */
  confirmedProduction?: true;
  raise?: RaiseRecord;
}

export const classRank = (dataClass: DataClass): number => DATA_CLASSES.indexOf(dataClass);
export const higherClass = (a: DataClass, b: DataClass): DataClass => (classRank(a) >= classRank(b) ? a : b);
export const lowerClass = (a: DataClass, b: DataClass): DataClass => (classRank(a) <= classRank(b) ? a : b);

/** A profile's name below the state folder: the form config.ts accepts, in lower case as `add` writes it. */
const PROFILE_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/i;

export function classFile(dataDir: string, profile: string): string {
  if (!PROFILE_NAME.test(profile)) throw new TypeError(`"${profile}" is not an instance name`);
  return path.join(dataDir, STATE_DIR, profile, CLASS_FILE);
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown, max = 300): value is string => typeof value === "string" && value.length <= max;
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isRole = (value: unknown): value is EnvironmentRole => value === "undeclared" || (ENVIRONMENT_ROLES as readonly unknown[]).includes(value);
const STORE_IDS: ReadonlySet<string> = new Set(STORES.map(({ id }) => id));

function marksOf(value: unknown): IdentityMarks | undefined {
  if (!isObject(value)) return undefined;
  const { instanceName, instanceId, servletUri } = value;
  if ([instanceName, instanceId, servletUri].some((mark) => mark !== undefined && !isText(mark))) return undefined;
  return {
    ...(instanceName !== undefined ? { instanceName: instanceName as string } : {}),
    ...(instanceId !== undefined ? { instanceId: instanceId as string } : {}),
    ...(servletUri !== undefined ? { servletUri: servletUri as string } : {}),
  };
}

const CLONE_SIGNALS: readonly unknown[] = ["instance-name", "instance-id", "servlet-uri", "production-flag"];
const isSkip = (value: unknown): value is RaiseSkip =>
  isObject(value) &&
  ["data", "config", "working"].includes(value.location as string) &&
  isText(value.path, 4096) &&
  isText(value.why) &&
  (value.folder === undefined || (isText(value.folder, 4096) && path.isAbsolute(value.folder)));

function raiseOf(value: unknown): RaiseRecord | undefined {
  if (!isObject(value) || !isText(value.id) || !isText(value.at) || !isDataClass(value.from) || !isDataClass(value.to)) return undefined;
  const { why, stores, skipped } = value;
  if (!Array.isArray(why) || !why.every((one) => RAISE_REASONS.includes(one as RaiseReason))) return undefined;
  const isStore = (one: unknown): one is RaiseStore =>
    isObject(one) && STORE_IDS.has(one.store as string) && isCount(one.files) && isCount(one.bytes) && typeof one.done === "boolean";
  if (!Array.isArray(stores) || !stores.every(isStore)) return undefined;
  if (skipped !== undefined && !(Array.isArray(skipped) && skipped.every(isSkip))) return undefined;
  return {
    id: value.id,
    at: value.at,
    from: value.from,
    to: value.to,
    why: why as RaiseReason[],
    stores: stores.map(({ store, files, bytes, done }) => ({ store, files, bytes, done })),
    ...(skipped ? { skipped } : {}),
  };
}

/** The record in `value`, or undefined when any part of it has another form. */
function recordOf(value: unknown): ClassRecord | undefined {
  if (!isObject(value) || value.v !== RECORD_VERSION || !isDataClass(value.dataClass) || !isDataClass(value.applied)) return undefined;
  if (!isRole(value.role) || !isText(value.confirmedAt) || !["add", "profile", "class"].includes(value.confirmedBy as string)) return undefined;
  const marks = value.marks === undefined ? undefined : marksOf(value.marks);
  if (value.marks !== undefined && !marks) return undefined;
  let clone: CloneRecord | undefined;
  if (value.clone !== undefined) {
    const seen = isObject(value.clone) ? marksOf(value.clone.marks) : undefined;
    if (!isObject(value.clone) || !seen || !isText(value.clone.at)) return undefined;
    const signals = value.clone.signals;
    if (!Array.isArray(signals) || !signals.length || !signals.every((one) => CLONE_SIGNALS.includes(one))) return undefined;
    clone = { at: value.clone.at, signals: signals as CloneSignal[], marks: seen };
  }
  if (value.production !== undefined && !isText(value.production)) return undefined;
  if (value.confirmedProduction !== undefined && value.confirmedProduction !== true) return undefined;
  const raise = value.raise === undefined ? undefined : raiseOf(value.raise);
  if (value.raise !== undefined && !raise) return undefined;
  return {
    v: RECORD_VERSION,
    dataClass: value.dataClass,
    role: value.role,
    confirmedAt: value.confirmedAt,
    confirmedBy: value.confirmedBy as ClassRecord["confirmedBy"],
    applied: value.applied,
    ...(marks ? { marks } : {}),
    ...(clone ? { clone } : {}),
    ...(value.production !== undefined ? { production: value.production as string } : {}),
    ...(value.confirmedProduction ? { confirmedProduction: true as const } : {}),
    ...(raise ? { raise } : {}),
  };
}

export type ReadRecord = { state: "ok"; record: ClassRecord } | { state: "absent" } | { state: "bad"; why: string };

/** Reads a profile's record: never through a link, only a regular file of at most 256 KB. */
export function readClassRecord(dataDir: string, profile: string): ReadRecord {
  let fd: number;
  try {
    fd = openSync(classFile(dataDir, profile), constants.O_RDONLY | NOFOLLOW | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    const code = errnoCode(error);
    return code === "ENOENT" ? { state: "absent" } : { state: "bad", why: `it cannot be read (${code})` };
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return { state: "bad", why: "it is not a regular file" };
    if (stat.size > RECORD_MAX_BYTES) return { state: "bad", why: "it is too long" };
    let value: unknown;
    try {
      value = JSON.parse(readFileSync(fd, "utf8"));
    } catch {
      return { state: "bad", why: "it is not JSON" };
    }
    const record = recordOf(value);
    return record ? { state: "ok", record } : { state: "bad", why: "it is not a class record" };
  } catch (error) {
    return { state: "bad", why: `it cannot be read (${errnoCode(error)})` };
  } finally {
    closeSync(fd);
  }
}

/** Writes the record whole or not at all (a temporary file, flushed, then renamed), mode 0600; throws a LocalIoError. */
export function writeClassRecord(dataDir: string, profile: string, record: ClassRecord): void {
  const file = classFile(dataDir, profile);
  mkdirPrivate(path.dirname(file), { root: dataDir });
  writeFileAtomic(file, `${JSON.stringify(record, null, 2)}\n`, { root: dataDir });
}

/** How long a command waits for another one that writes the record. */
const CLASS_LOCK_WAIT_MS = 2000;

/** Runs `step` while this process alone writes the profile's record; a LockBusyError after two seconds. */
export function withClassLock<T>(dataDir: string, profile: string, step: (lock: Lock) => T, options: LockOptions = {}): T {
  const file = classFile(dataDir, profile);
  mkdirPrivate(path.dirname(file), { root: dataDir });
  const lock = acquireLock(`${file}.lock`, { root: dataDir, waitMs: CLASS_LOCK_WAIT_MS, ...options });
  try {
    return step(lock);
  } finally {
    lock.release();
  }
}

/** What a profile's file declares. */
export interface DeclaredClass {
  name: string;
  dataClass: DataClass;
  role: EnvironmentRole;
  protected: boolean;
  /** The authorisation record in the profile (B-230). */
  authorisation?: AuthRecord;
}

export interface ClassState {
  /** The class in force. */
  dataClass: DataClass;
  role: EnvironmentRole;
  policy: DataPolicy;
  /** What the profile declares. */
  declared: DataClass;
  /** For the person: a lowering that does not count, a suspected clone, a record that cannot be read, a raise under way. */
  warnings: string[];
  record?: ClassRecord;
  /** What a person who confirms the class must see and `warnings` does not say, as it changes nothing here. */
  signals: string[];
  /** The local stores still hold what the class in force does not allow: the next asking command removes it. */
  due: boolean;
  /** The profile declares a higher class than the confirmed one: the next asking command confirms it. */
  raisedByHand: boolean;
}

/**
 * The line that names a record that cannot be used (B-271): its class counts as `confidential` until a person confirms
 * one, which `how` says where; `class --lower` and `add` at a terminal show it before their question (FIX-270).
 */
export function unusableRecord(name: string, why: string, how: string): string {
  return `${name}: the record of its confirmed class is not usable (${why}), so the class is confidential, and what is stored was kept under a class nobody knows: ${how}, and the next run, probe or discover then removes what is stored, unless the class is synthetic`;
}

/** The line that names a suspected clone a record holds (B-271), with what ends it (`how`); `add` at a terminal shows it too (FIX-270). */
export function suspectedClone(name: string, how: string): string {
  return `${name}: a suspected clone: it is not the instance whose class was confirmed: ${how}`;
}

/** The class, role and policy in force for a profile at `now`, from its file and its record. Reads only. */
export function classState(declared: DeclaredClass, dataDir: string, now: () => number = Date.now): ClassState {
  const read = readClassRecord(dataDir, declared.name);
  const record = read.state === "ok" ? read.record : undefined;
  const { name } = declared;
  const warnings: string[] = [];
  const confirm = `ai-4-snow class -i ${name} --lower`;
  const confirmed = record ? higherClass(declared.dataClass, record.dataClass) : declared.dataClass;
  if (record && classRank(declared.dataClass) < classRank(record.dataClass)) {
    warnings.push(
      `${name}: the profile says ${declared.dataClass}, lower than the confirmed class ${record.dataClass}, which counts: a person lowers it with ${confirm}`,
    );
  }
  const role = record && record.role !== "undeclared" ? record.role : declared.role;
  if (role !== declared.role)
    warnings.push(`${name}: the profile says the role ${declared.role}, but ${role} was confirmed and counts: a person changes it with ${confirm}`);
  if (read.state === "bad") warnings.push(unusableRecord(name, read.why, `a person confirms the class again with ${confirm}`));
  const authorised = recordOn(declared.authorisation, now);
  // Whether a clone was suspected is in that record: without it the authorisation does not count either.
  if (read.state === "bad" && authorised.record === "valid")
    Object.assign(authorised, { record: "invalid", recordWhy: "the record of the confirmed class cannot be read" });
  const policy = dataPolicy({
    profile: name,
    dataClass: read.state === "bad" ? "confidential" : confirmed,
    protected: declared.protected,
    role,
    ...authorised,
    signals: {
      clone: record?.clone !== undefined,
      // OD-46 (FIX-263): a production signal gives at least `confidential`, also over a lower class a person confirmed.
      production: (record?.production !== undefined || record?.confirmedProduction === true) as Signal,
      ...(record?.production === undefined && record?.confirmedProduction ? { productionConfirmed: true } : {}),
    },
  });
  warnings.push(...policy.warnings.filter((warning) => policy.raisedBy.length > 0 && !/authorisation record/.test(warning)));
  // On a class that is confidential anyway these raise nothing, but the confirmation is not about this instance.
  if (record?.clone && !policy.raisedBy.length) warnings.push(suspectedClone(name, `a person confirms the class and role again with ${confirm}`));
  const signals = [
    ...(record?.production !== undefined && !policy.raisedBy.length ? [`${name}: the instance says it is production`] : []),
    ...(record?.production === undefined && record?.confirmedProduction
      ? [
          `${name}: the instance says it is production, which was shown when the class was confirmed last; while it says so, the class in force is at least confidential`,
        ]
      : []),
  ];
  const due = record !== undefined && (record.raise !== undefined || classRank(policy.dataClass) > classRank(record.applied));
  if (due)
    warnings.push(
      `${name}: the class went up to ${policy.dataClass}, and what it does not allow is still on this machine: the next run, probe or discover removes it`,
    );
  return {
    dataClass: policy.dataClass,
    role,
    policy,
    declared: declared.dataClass,
    warnings,
    signals,
    ...(record ? { record } : {}),
    due,
    raisedByHand: record !== undefined && classRank(declared.dataClass) > classRank(record.dataClass),
  };
}

/** What a run reported about the instance (its meta marker). */
export interface Observed {
  instanceName?: string | undefined;
  instanceId?: string | undefined;
  production?: "true" | "false" | undefined;
}

const marksReported = (live: Observed): IdentityMarks => ({
  ...(live.instanceName ? { instanceName: live.instanceName.slice(0, 300) } : {}),
  ...(live.instanceId ? { instanceId: live.instanceId.slice(0, 300) } : {}),
});

/**
 * What raises the class by a run's own report and stands in no usable record: one that could not be written, that is not
 * there, or that went during the run (B-959). `known` are the marks confirmed before the run. They count unless a person
 * confirmed the class: a record that went and was made again took the marks of whatever answered.
 */
export function unheldFloors(dataDir: string, profile: string, host: string, live: Observed, known?: IdentityMarks): ClassFloor[] {
  const read = readClassRecord(dataDir, profile);
  const record = read.state === "ok" ? read.record : undefined;
  return reportedFloors(record, record?.confirmedBy === "class" ? record.marks : (known ?? record?.marks), host, live);
}

/** What raises the class by a run's own report, beside `record` and the `confirmed` marks. */
export function reportedFloors(record: ClassRecord | undefined, confirmed: IdentityMarks | undefined, host: string, live: Observed): ClassFloor[] {
  const production = live.production === "true";
  const clone = cloneDecision({ host, ...(confirmed ? { confirmed } : {}), live: { ...marksReported(live), production } }).suspected;
  return [
    ...(clone && !record?.clone ? (["clone"] as const) : []),
    ...(production && record?.production === undefined && !record?.confirmedProduction ? (["production"] as const) : []),
  ];
}

/**
 * Keeps what a run reported: the first marks after a confirmation are the confirmed instance's; later ones
 * that differ are a suspected clone, which stays until a person confirms again, as a production flag does; the confirmed
 * instance's own run that reads `false` drops a production flag a person confirmed (FIX-263).
 * Returns the record when it changed. The caller holds the record's lock, but for `dryRun`, which writes nothing.
 */
export function observeInstance(dataDir: string, profile: string, host: string, live: Observed, now: number, dryRun = false): ClassRecord | undefined {
  const read = readClassRecord(dataDir, profile);
  if (read.state !== "ok") return undefined;
  const { record } = read;
  const marks = marksReported(live);
  const next: ClassRecord = { ...record };
  const at = new Date(now).toISOString();
  const decision = cloneDecision({ host, ...(record.marks ? { confirmed: record.marks } : {}), live: { ...marks, production: live.production === "true" } });
  if (decision.suspected && !record.clone) next.clone = { at, signals: decision.signals, marks };
  // A mark the confirmation did not have yet is added, never one that differs.
  else if (!decision.suspected && !record.clone) next.marks = { ...marks, ...record.marks };
  if (live.production === "true" && record.production === undefined && !record.confirmedProduction) next.production = at;
  // FIX-263: the confirmed instance's own run that reads `false` ends the floor its confirmation kept, so the confirmed class
  // counts again; an unconfirmed flag still waits for a person (B-271), and another instance's answer ends nothing. The
  // stores count as swept for that class only, as after `class --lower`, so the floor's return is a raise again.
  if (live.production === "false" && record.confirmedProduction && !decision.suspected && !record.clone) {
    delete next.confirmedProduction;
    next.applied = lowerClass(record.applied, record.dataClass);
  }
  if (JSON.stringify(next) === JSON.stringify(record)) return undefined;
  if (!dryRun) writeClassRecord(dataDir, profile, next);
  return next;
}

export interface RaiseOptions {
  dataDir: string;
  configDir: string;
  /** A working folder whose `.ai4snow/out` holds spill files. */
  cwd?: string;
  now: () => number;
  newId: () => string;
  /** Renews the caller's locks, before each store and each removal; a throw (a lock that was lost) stops the raise there, and it stays open. */
  renew?: () => void;
  /** Writes the journal line of a raise that covered everything, before the record drops it: a raise whose line is not written stays open. */
  journal: (receipt: RaiseRecord) => void;
  /** Called before each removal: a throw stops the raise there (tests simulate an interruption). */
  beforeRemove?: (file: string) => void;
}

/** What a raise did: its receipt, and whether it is finished (nothing left it could not cover). */
export interface RaiseResult {
  receipt: RaiseRecord;
  complete: boolean;
  /** It went on with a raise that an earlier command began. */
  resumed: boolean;
}

/** `builds` first: without them no build reads as whole (stores.ts), whatever the rest still holds. */
const raiseOrder = (): StoreId[] => {
  const { sweeps } = sweepPlan("raise");
  return [...sweeps.filter((store) => store === "builds"), ...sweeps.filter((store) => store !== "builds")];
};

/** Files an operating system leaves in any folder somebody opened. */
const SYSTEM_FILES = new Set([".ds_store", "thumbs.db", "desktop.ini"]);

/** A path that keeps a raise open: not one of a shared folder that no store owns, nor an operating system's own file. */
const holdsOpen = ({ path: relative, shared }: SweepSkip): boolean => !shared && !SYSTEM_FILES.has(path.posix.basename(relative).toLowerCase());

/**
 * Brings the local stores down to the class in force: nothing when they are there already, else every
 * sweep of the registry, store by store. The caller holds the instance's knowledge lock and its record's. The record is
 * written before the first deletion and after each store; when all are covered, the journal gets its
 * line, then the raise leaves the record. A store that was swept is not swept again by a later attempt, which tries
 * only the paths that were not covered: a spill file in the working folder it was found in, also from another one.
 * A class that the profile raised becomes the confirmed one first, so a later hand edit cannot lower it. A raise that
 * ends says that the stores fit the class in force, never a higher one: what was kept since was kept under that class.
 */
export function raiseStores(state: ClassState, profile: string, options: RaiseOptions): RaiseResult | undefined {
  const read = readClassRecord(options.dataDir, profile);
  if (read.state !== "ok" || !state.record) return undefined;
  let { record } = read;
  const save = (next: ClassRecord): void => writeClassRecord(options.dataDir, profile, (record = next));
  const to = state.dataClass;
  const at = new Date(options.now()).toISOString();
  const why: RaiseReason[] = [
    ...(record.clone ? (["clone"] as const) : []),
    ...(record.production !== undefined || record.confirmedProduction ? (["production"] as const) : []),
    ...(classRank(higherClass(state.declared, record.dataClass)) > classRank(record.applied) ? (["profile"] as const) : []),
  ];
  if (classRank(state.declared) > classRank(record.dataClass)) save({ ...record, dataClass: state.declared, confirmedAt: at, confirmedBy: "profile" });
  if (record.raise === undefined && classRank(to) <= classRank(record.applied)) return undefined;
  const order = raiseOrder();
  const open = record.raise;
  const recorded = open?.skipped ?? [];
  /** The working folders whose spill files an earlier attempt could not cover, but for this command's own. */
  const elsewhere = [...new Set(recorded.flatMap(({ folder }) => (folder === undefined || folder === options.cwd ? [] : [folder])))];
  const sweepIn = (store: StoreId, cwd: string | undefined, how: { dryRun?: boolean; within?: ReadonlySet<string> }): SweepReceipt =>
    sweepInstance(profile, {
      dataDir: options.dataDir,
      configDir: options.configDir,
      ...(cwd !== undefined ? { cwd } : {}),
      reason: "raise",
      stores: [store],
      ...how,
      beforeRemove: (file) => {
        options.renew?.();
        options.beforeRemove?.(file);
      },
    });
  /** Sweeps a store, or with `only` the recorded paths of it, here and in the working folders the record names. */
  const sweep = (store: StoreId, how: { dryRun?: boolean; only?: boolean } = {}): { files: number; bytes: number; skipped: RaiseSkip[] } => {
    const sum = { files: 0, bytes: 0, skipped: [] as RaiseSkip[] };
    for (const cwd of [options.cwd, ...elsewhere]) {
      const here = recorded.filter(({ folder }) => folder === cwd || (cwd === options.cwd && folder === undefined));
      const within = how.only || cwd !== options.cwd ? new Set(here.map(pathKey)) : undefined;
      if (within && !within.size) continue;
      const receipt = sweepIn(store, cwd, { ...(how.dryRun ? { dryRun: true } : {}), ...(within ? { within } : {}) });
      const went = receipt.swept.find((one) => one.store === store);
      sum.files += went?.files ?? 0;
      sum.bytes += went?.bytes ?? 0;
      for (const skip of receipt.skipped) {
        // What hides a recorded path (a folder above it that became a link) leaves that path uncovered, and it alone.
        const below = within ? here.filter((one) => one.location === skip.location && one.path.startsWith(`${skip.path}/`)) : [];
        if (below.length) sum.skipped.push(...below.map((one) => ({ ...one, why: `${skip.path}: ${skip.why}`.slice(0, 300) })));
        else sum.skipped.push({ ...skip, ...(skip.location === "working" && cwd !== undefined ? { folder: cwd } : {}) });
      }
    }
    return sum;
  };
  // A class that went up again while the raise was open has every store swept again.
  const again = open !== undefined && classRank(to) > classRank(open.to);
  const raise: RaiseRecord = open
    ? {
        ...open,
        to: higherClass(open.to, to),
        // A store this version adds joins it.
        stores: order.map((id) => {
          const entry = open.stores.find(({ store }) => store === id) ?? { store: id, files: 0, bytes: 0, done: false };
          return { ...entry, done: entry.done && !again };
        }),
      }
    : {
        id: options.newId(),
        at,
        from: record.applied,
        to,
        why,
        stores: order.map((id) => {
          const { files, bytes } = sweep(id, { dryRun: true });
          return { store: id, files, bytes, done: false };
        }),
      };
  save({ ...record, raise });
  const skipKey = (skip: RaiseSkip): string => `${skip.folder ?? ""}:${pathKey(skip)}`;
  const left = new Map<string, RaiseSkip>();
  // Only the record names a spill file of another working folder: until a new whole sweep has tried it, it stays there.
  const untried = new Map((again ? recorded : []).filter(({ folder }) => folder !== undefined).map((skip) => [skipKey(skip), skip]));
  const keep = (skips: readonly RaiseSkip[]): void => {
    for (const skip of skips.filter(holdsOpen)) left.set(skipKey(skip), skip);
    // Those first, as a whole sweep, which runs again when there are more, finds all others.
    const all = [...new Map([...untried, ...left]).values()].sort((a, b) => Number(b.folder !== undefined) - Number(a.folder !== undefined));
    if (all.length) raise.skipped = all.slice(0, RAISE_SKIPPED_MAX);
    else delete raise.skipped;
  };
  // What an earlier attempt did not cover, in every store: a path names its folder at times, not its store.
  if (recorded.length && !again)
    keep(
      order.flatMap((store) => {
        options.renew?.();
        return sweep(store, { only: true }).skipped;
      }),
    );
  else keep([]);
  for (const entry of raise.stores.filter(({ done }) => !done)) {
    options.renew?.();
    const went = sweep(entry.store);
    if (entry.store === "spill") untried.clear();
    // What an interrupted attempt removed was counted before it began; what came since is more.
    entry.files = Math.max(entry.files, went.files);
    entry.bytes = Math.max(entry.bytes, went.bytes);
    keep(went.skipped);
    entry.done = true;
    // With more paths than the record lists, also of a store swept before, only another whole sweep finds them again.
    if (new Set([...untried.keys(), ...left.keys()]).size > RAISE_SKIPPED_MAX) for (const one of raise.stores) one.done = false;
    save({ ...record, raise });
  }
  if (left.size) {
    save({ ...record, raise });
    return { receipt: raise, complete: false, resumed: open !== undefined };
  }
  options.journal(raise);
  const { raise: _finished, ...rest } = record;
  save({ ...rest, applied: lowerClass(raise.to, to) });
  return { receipt: raise, complete: true, resumed: open !== undefined };
}
