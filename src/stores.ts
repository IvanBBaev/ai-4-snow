// The store registry (OD-31 C6 and Q5; B-229): every local store of instance data, the paths it
// owns and the sweep that removes one instance's part of it. Raising the class (B-271) and
// `forget` work from this list. test/policy.test.js runs a fixture flow and checks that every file
// the CLI wrote into the data and config folders belongs to a store here, so a new store adds its
// entry (and a step of that flow) in the same commit. A leaf module: node:fs, node:path, the lock
// and the attempt guard whose file it rewrites; the other file names repeat the owning modules'
// constants, and the test compares them.
//
// A sweep never follows a link and never touches another instance's part. It first removes what
// makes a build readable (current.txt, each build's meta.json, the flat layout's meta.json, the
// resume checkpoint), then the rest, so an interruption never leaves a half-deleted build that
// reads as whole; run it again to finish. What it cannot cover (a link, a folder it cannot read,
// a file no store owns in the instance's folders) is listed in the receipt's `skipped`, and the
// receipt is `complete` only without any. Lock files are never swept: the caller holds the
// instance's lock (B-271, FORGET) and releases it. Not covered: a file named with `--out` outside
// the data folder (the user's own file; on `confidential` there is none, B-959) and the old
// single-folder layout (`migrate` moves it into these folders).

import { lstatSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, unlinkSync, writeFileSync, type Stats } from "node:fs";
import path from "node:path";
import { withAttemptsLock } from "./analyzer/attempts.js";
import { LockBusyError, retryFs } from "./lock.js";

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

export type StoreId =
  | "journal"
  | "spill"
  | "pages"
  | "raw"
  | "index-db"
  | "builds"
  | "deleted-builds"
  | "lineage"
  | "live"
  | "capabilities"
  | "attempts"
  | "auth-backoff"
  | "history-key"
  | "instance-salt"
  | "store-identity"
  | "data-class"
  | "story-key"
  | "profile"
  | "locks";

/** The folder a store's files are in: the data folder, the config folder, or a working folder (`.ai4snow/`). */
export type Location = "data" | "config" | "working";

export interface StoreDefinition {
  id: StoreId;
  /** What it holds, for a receipt. */
  title: string;
  locations: readonly Location[];
  /** Raising the class sweeps it (OD-31: raising deletes every store), or keeps it, for `keeps`. */
  raise: Rule;
  /** `forget` sweeps it, or keeps it, for `keeps` (the profile: unless forget is given `--profile`). */
  forget: Rule;
}

export type Rule = { sweep: true } | { sweep: false; keeps: string };

const SWEEP: Rule = deepFreeze({ sweep: true });

const GUARD: Rule = deepFreeze({ sweep: false, keeps: "a guard that holds no instance data: clearing it would weaken it" });

const REGISTRY: Record<StoreId, StoreDefinition> = {
  journal: {
    id: "journal",
    title: "the journal (history/<instance>.jsonl, and beside it the note of how far it is known clean)",
    locations: ["data"],
    raise: {
      sweep: false,
      keeps: "every line stays (OD-15); since B-252 no line keeps a result value, and kept values are a store of their own (B-242, B-246)",
    },
    forget: SWEEP,
  },
  spill: {
    id: "spill",
    title: "spill files (out/, and .ai4snow/out in a working folder) and spill objects (history/<instance>/objects/spill/)",
    locations: ["data", "working"],
    raise: SWEEP,
    forget: SWEEP,
  },
  pages: { id: "pages", title: "the page cache of every build (pages/)", locations: ["data"], raise: SWEEP, forget: SWEEP },
  raw: { id: "raw", title: "the rows of every build as discover read them (raw/)", locations: ["data"], raise: SWEEP, forget: SWEEP },
  "index-db": { id: "index-db", title: "the SQLite index of every build (index.db)", locations: ["data"], raise: SWEEP, forget: SWEEP },
  builds: {
    id: "builds",
    title:
      "knowledge builds (the current one and the one before it), discover's staging, the staleness notice and the record of the last discover that found the current build unchanged",
    locations: ["data"],
    raise: SWEEP,
    forget: SWEEP,
  },
  "deleted-builds": {
    id: "deleted-builds",
    title: "the builds deleted for their masking version (knowledge/<instance>/deleted-builds.json: build id, reason, masking version, time)",
    locations: ["data"],
    raise: { sweep: false, keeps: "a value-free receipt: build ids, masking versions and times, no instance data" },
    forget: SWEEP,
  },
  lineage: {
    id: "lineage",
    title:
      "the list of published builds (knowledge/<instance>/builds.jsonl: ids, times, the instance's identity, content hashes, names of changed datasets and tables)",
    locations: ["data"],
    raise: SWEEP,
    forget: SWEEP,
  },
  live: {
    id: "live",
    title: "the last identity a run reported (live.json)",
    locations: ["data"],
    // FIX-263: it holds no instance data, and it holds the production signal a raise rests on, which `run --raw` reads
    // (FIX-139); a discover drops a `false` it cannot show is of the same instance itself (FIX-221).
    raise: { sweep: false, keeps: "the identity and the production answer the last runs reported: no instance data, and the signal a raise rests on" },
    forget: SWEEP,
  },
  capabilities: { id: "capabilities", title: "the probed ES level (capabilities.json)", locations: ["data"], raise: SWEEP, forget: SWEEP },
  attempts: { id: "attempts", title: "the attempt guard's entries (state/attempts.json)", locations: ["data"], raise: GUARD, forget: SWEEP },
  "auth-backoff": { id: "auth-backoff", title: "a failed sign-in (state/<instance>/auth-fail.json)", locations: ["data"], raise: GUARD, forget: SWEEP },
  "history-key": {
    id: "history-key",
    title: "the installation key (history.key; shared by every instance, which each has its own salt)",
    locations: ["config"],
    raise: { sweep: false, keeps: "a key protects the fingerprints and holds no data" },
    forget: SWEEP,
  },
  "instance-salt": {
    id: "instance-salt",
    title: "the instance key's salt (state/<key>/keys.salt): destroying it makes every fingerprint of the instance unknown (B-025)",
    locations: ["data"],
    raise: { sweep: false, keeps: "a key protects the fingerprints and holds no data" },
    forget: SWEEP,
  },
  "store-identity": {
    id: "store-identity",
    title: "the identity the instance key is bound to (state/<key>/identity.json: host, instance_id, profile names)",
    locations: ["data"],
    raise: GUARD,
    forget: SWEEP,
  },
  "data-class": {
    id: "data-class",
    title: "the confirmed data class and role, with the record of a raise under way (state/<instance>/class.json; B-271)",
    locations: ["data"],
    raise: GUARD,
    forget: {
      sweep: false,
      keeps: "the confirmed class stays with the profile, unless forget is given --profile: without it a hand edit could lower the class",
    },
  },
  "story-key": {
    id: "story-key",
    title: "each story's key (stories/<key>/<story>/story.key): destroying it destroys the story's value hashes (B-025)",
    locations: ["data"],
    raise: { sweep: false, keeps: "a key protects the value hashes and holds no data" },
    forget: SWEEP,
  },
  profile: {
    id: "profile",
    title: "the profile (instances/<instance>.env, and default when it names the profile)",
    locations: ["config"],
    raise: { sweep: false, keeps: "the profile is configuration" },
    forget: { sweep: false, keeps: "the profile stays unless forget is given --profile" },
  },
  locks: {
    id: "locks",
    title:
      "locks (knowledge/<instance>/lock, knowledge/<instance>/live.json.lock, history/<instance>.jsonl.lock, state/attempts.json.lock, state/<instance>/class.json.lock, and beside each the claims and marks of its last epochs)",
    locations: ["data"],
    raise: {
      sweep: false,
      keeps: "a lock and the claims and marks of its last epochs hold a process id, a host name and times, no instance data; its holder releases the lock",
    },
    forget: {
      sweep: false,
      keeps: "a lock and the claims and marks of its last epochs hold a process id, a host name and times, no instance data; its holder releases the lock",
    },
  },
};

export const STORES: readonly StoreDefinition[] = deepFreeze(Object.values(REGISTRY));
export const STORE_IDS: readonly StoreId[] = deepFreeze(Object.keys(REGISTRY) as StoreId[]);

/** Who owns a path: a store (an instance's part, or the install's when `instance` is absent), or a folder that only holds stores. */
export type Ownership = { store: StoreId; instance?: string } | { container: true; instance?: string };

/** A production read left beside live.json while its lock was held, and its temporary file (FIX-211). */
const LIVE_MARK = /^live\.json\.mark-[0-9a-f]{16}(?:\.tmp-\d+)?$/;
const TEMP = /\.tmp-\d+$/;
/** A temporary file of the attempt guard's writers (src/analyzer/attempts.ts, and the sweep below). */
const ATTEMPTS_TEMP = /^attempts\.json\.\d+\.tmp$/;
const BUILD_ID = /^\d{8}T\d{6}Z-[0-9a-f]{6}$/;
const FLAT_FILE = /^(?:meta\.json|INDEX\.md|[a-z_]+\.tsv)$/;
const SPILL_FILE = /^(.+)-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(?:-\d+)?\.json$/;
const INDEX_DB = /^index\.db(?:-journal|-wal|-shm)?$/;
const INSTANCE_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/i;
/** Beside a lock (src/lock.ts, B-022): the claim of an epoch, its done mark, a holder renamed by a take-over. */
const LOCK_SIBLING = /^\.(?:e[1-9][0-9]{0,14}|r[1-9][0-9]{0,14}|s[1-9][0-9]{0,14}-[0-9a-f]{16})$/;

const own = (store: StoreId, instance?: string): Ownership => (instance === undefined ? { store } : { store, instance });
const folder = (instance?: string): Ownership => (instance === undefined ? { container: true } : { container: true, instance });
/** `name`, or `name` with a writer's temporary suffix. */
const named = (entry: string, name: string): boolean => entry === name || (entry.startsWith(`${name}.tmp-`) && TEMP.test(entry));

/** `history/<instance>/objects/<kind>/<name>.json` (B-242, src/store/cas.ts), and an object's temporary file. */
const OBJECT_FILE = /^(?:[0-9a-f]{64}\.json|\.[0-9a-f]{64}\.json\.[0-9a-f]{16}\.tmp)$/;

function objectsOwner(instance: string, [objects, kind, file, ...rest]: string[]): Ownership | undefined {
  if (objects === undefined) return folder(instance);
  if (objects !== "objects" || rest.length) return undefined;
  if (kind === undefined) return folder(instance);
  if (kind !== "spill") return undefined;
  if (file === undefined) return folder(instance);
  return OBJECT_FILE.test(file) ? own("spill", instance) : undefined;
}

function historyOwner([name, ...rest]: string[]): Ownership | undefined {
  if (name === undefined) return folder();
  if (!name.includes(".")) return objectsOwner(name, rest);
  if (rest.length) return undefined;
  if (name === ".legacy-scrubbed") return own("journal");
  // How far a journal is known clean (src/history-clean.ts), and that note's temporary file (src/fs/atomic.ts).
  const note = /^(?:([^.]+)\.jsonl\.clean|\.([^.]+)\.jsonl\.clean\.[0-9a-f]{16}\.tmp)$/.exec(name);
  if (note) return own("journal", note[1] ?? note[2]);
  const match = /^([^.]+)\.jsonl(\.lock(\.[^.]+)?|\.tmp-\d+)?$/.exec(name);
  if (!match?.[1]) return undefined;
  if (match[3] !== undefined && !LOCK_SIBLING.test(match[3])) return undefined;
  return own(match[2]?.startsWith(".lock") ? "locks" : "journal", match[1]);
}

function spillOwner([name, ...rest]: string[]): Ownership | undefined {
  if (name === undefined) return folder();
  const instance = rest.length ? undefined : SPILL_FILE.exec(name)?.[1];
  return instance === undefined ? undefined : own("spill", instance);
}

function buildOwner(instance: string, [id, part, ...rest]: string[]): Ownership | undefined {
  if (id === undefined) return folder(instance);
  if (id.includes(".staging-")) return own("builds", instance);
  if (!BUILD_ID.test(id)) return undefined;
  if (part === "pages") return own("pages", instance);
  if (part === "raw") return own("raw", instance);
  if (part !== undefined && !rest.length && INDEX_DB.test(part)) return own("index-db", instance);
  return own("builds", instance);
}

function knowledgeOwner([name, entry, ...rest]: string[]): Ownership | undefined {
  if (name === undefined) return folder();
  const staging = /^([^.]+)\.staging-\d+$/.exec(name)?.[1];
  if (staging) return own("builds", staging);
  if (name.includes(".")) return undefined;
  if (entry === undefined) return folder(name);
  if (entry === "builds") return buildOwner(name, rest);
  if (entry === "staging") return own("builds", name);
  if (rest.length) return undefined;
  if (named(entry, "live.json")) return own("live", name);
  if (LIVE_MARK.test(entry)) return own("live", name);
  if (entry.startsWith("live.json.lock") && (entry === "live.json.lock" || LOCK_SIBLING.test(entry.slice("live.json.lock".length)))) return own("locks", name);
  if (named(entry, "capabilities.json")) return own("capabilities", name);
  if (entry === "lock" || (entry.startsWith("lock.") && LOCK_SIBLING.test(entry.slice("lock".length)))) return own("locks", name);
  if (named(entry, "deleted-builds.json")) return own("deleted-builds", name);
  // B-330: with the names src/fs/atomic.ts writes them under first.
  if (entry === "builds.jsonl" || /^\.builds\.jsonl\.[0-9a-f]{16}\.tmp$/.test(entry)) return own("lineage", name);
  if (entry === "confirmed.json" || /^\.confirmed\.json\.[0-9a-f]{16}\.tmp$/.test(entry)) return own("builds", name);
  if (named(entry, "current.txt") || named(entry, "STALE.md") || FLAT_FILE.test(entry.replace(TEMP, ""))) return own("builds", name);
  return undefined;
}

function stateOwner([name, file, ...rest]: string[]): Ownership | undefined {
  if (name === undefined) return folder();
  if (name === "attempts.json" || ATTEMPTS_TEMP.test(name)) return file === undefined ? own("attempts") : undefined;
  if (name.startsWith("attempts.json.lock")) {
    const sibling = name.slice("attempts.json.lock".length);
    return file === undefined && (sibling === "" || LOCK_SIBLING.test(sibling)) ? own("locks") : undefined;
  }
  if (name.includes(".") || rest.length) return undefined;
  if (file === undefined) return folder(name);
  if (file === "auth-fail.json") return own("auth-backoff", name);
  // B-025: the instance key's salt and identity binding (src/keys.ts), with the names they are written under.
  if (file === "keys.salt" || /^\.keys\.salt\.[0-9a-f]{16}\.tmp$/.test(file)) return own("instance-salt", name);
  // B-271: the confirmed class (src/class-record.ts).
  if (file === "class.json" || /^\.class\.json\.[0-9a-f]{16}\.tmp$/.test(file)) return own("data-class", name);
  if (file.startsWith("class.json.lock")) {
    const sibling = file.slice("class.json.lock".length);
    return sibling === "" || LOCK_SIBLING.test(sibling) ? own("locks", name) : undefined;
  }
  if (file === "identity.json" || /^\.identity\.json\.[0-9a-f]{16}\.tmp$/.test(file)) return own("store-identity", name);
  return undefined;
}

/** `stories/<key>/<story>/`: B-025's story key (src/keys.ts); the rest of a story's folder is B-907's to register. */
function storiesOwner([key, story, file, ...rest]: string[]): Ownership | undefined {
  if (key === undefined) return folder();
  if (key.includes(".")) return undefined;
  if (story === undefined) return folder(key);
  if (story.includes(".") || rest.length) return undefined;
  if (file === undefined) return folder(key);
  return file === "story.key" || /^\.story\.key\.[0-9a-f]{16}\.tmp$/.test(file) ? own("story-key", key) : undefined;
}

/**
 * The owner of a path below a location's root (`/`-separated; "" is the root itself), or
 * undefined when no registered store owns it. In a working folder only `.ai4snow/` is ours.
 */
export function ownerOf(location: Location, relative: string): Ownership | undefined {
  const parts = relative.split("/").filter((part) => part !== "");
  const [top, ...rest] = parts;
  if (location === "working") {
    if (top === undefined) return folder();
    if (top !== ".ai4snow") return undefined;
    const [out, file, ...more] = rest;
    if (out === undefined) return folder();
    // The `.gitignore` the CLI writes (B-238) is shared by every instance: kept, never swept, not reported.
    if (out === ".gitignore" && file === undefined) return folder();
    if (out !== "out" || more.length) return undefined;
    return file === undefined ? folder() : spillOwner([file]);
  }
  if (location === "config") {
    if (top === undefined || (top === "instances" && !rest.length)) return folder();
    if (!rest.length && top !== undefined && (named(top, "history.key") || /^\.history\.key\.[0-9a-f]{16}\.tmp$/.test(top))) return own("history-key");
    if (top === "default" && !rest.length) return own("profile");
    // With the temporary name `class --lower` rewrites a profile under (src/fs/atomic.ts, B-271).
    const entry = rest[0] ?? "";
    const profile = top === "instances" && rest.length === 1 ? (/^\.(.+)\.env\.[0-9a-f]{16}\.tmp$/.exec(entry) ?? /^(.+)\.env$/.exec(entry))?.[1] : undefined;
    return profile === undefined ? undefined : own("profile", profile);
  }
  switch (top) {
    case undefined:
      return folder();
    case "history":
      return historyOwner(rest);
    case "out":
      return spillOwner(rest);
    case "knowledge":
      return knowledgeOwner(rest);
    case "state":
      return stateOwner(rest);
    case "stories":
      return storiesOwner(rest);
    default:
      return undefined;
  }
}

export interface SweepOptions {
  dataDir: string;
  configDir: string;
  /** A working folder whose `.ai4snow/out` holds spill files the data folder could not take. */
  cwd?: string;
  /** `raise`: the stores raising the class sweeps (B-271); `forget`: every store but the locks. */
  reason: "raise" | "forget";
  /** `forget` only: the profile too (`forget --profile`). */
  profile?: boolean;
  /** Only these of the stores `reason` sweeps (B-271 sweeps one at a time and keeps its receipt between them). */
  stores?: readonly StoreId[];
  /** Only these paths (`pathKey`) and what lies below them: what an earlier sweep could not cover (B-271). */
  within?: ReadonlySet<string>;
  /** Count only; nothing is deleted. */
  dryRun?: boolean;
  /** Called before each removal; a throw stops the sweep there (tests simulate an interruption). */
  beforeRemove?: (file: string) => void;
}

export interface SweepCount {
  store: StoreId;
  /** Files and links removed. */
  files: number;
  bytes: number;
  /** Entries removed from a shared file (the attempt guard). */
  entries?: number;
}

/** A path the sweep could not cover, below its location's folder, and why. */
export interface SweepSkip {
  location: Location;
  path: string;
  why: string;
  /** No store owns it, and it lies in a folder that no instance has to itself (a script in `.ai4snow/`): nothing says whose it is. */
  shared?: true;
}

/** A path of a sweep as `SweepOptions.within` names it. */
export const pathKey = ({ location, path: relative }: Pick<SweepSkip, "location" | "path">): string => `${location}:${relative}`;

/**
 * What a sweep removed, per store (zeros included), the stores it kept, with the reason, and what
 * it could not cover. A caller (B-271's raise, FORGET) reports success only when `complete`:
 * otherwise it shows `skipped` to the person, since data may remain behind those paths.
 */
export interface SweepReceipt {
  instance: string;
  reason: "raise" | "forget";
  dryRun: boolean;
  swept: SweepCount[];
  kept: Array<{ store: StoreId; why: string }>;
  skipped: SweepSkip[];
  /** True when nothing was skipped. */
  complete: boolean;
}

const RM = { force: true, maxRetries: 10, retryDelay: 100 } as const;

const errorCode = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "error";
};

/** The stores a sweep of `reason` removes, and the ones it keeps with the reason. */
export function sweepPlan(reason: "raise" | "forget", profile = false): { sweeps: StoreId[]; kept: Array<{ store: StoreId; why: string }> } {
  const sweeps: StoreId[] = [];
  const kept: Array<{ store: StoreId; why: string }> = [];
  for (const store of STORES) {
    const rule = reason === "forget" && (store.id === "profile" || store.id === "data-class") && profile ? SWEEP : store[reason];
    if (rule.sweep) sweeps.push(store.id);
    else kept.push({ store: store.id, why: rule.keeps });
  }
  return { sweeps, kept };
}

/** What makes a build readable (currentBuild, findBuild, `--resume`): removed before anything else. */
function readabilityMarker(location: Location, relative: string): boolean {
  const [top, , ...rest] = relative.split("/");
  if (location !== "data" || top !== "knowledge") return false;
  const [first, second, third] = rest;
  if (rest.length === 1) return first === "current.txt" || first === "meta.json";
  if (rest.length === 2) return first === "staging" && second === "checkpoint.json";
  return rest.length === 3 && first === "builds" && BUILD_ID.test(second ?? "") && third === "meta.json";
}

/** Records a path the sweep could not cover. */
type Skip = (location: Location, relative: string, why: string, shared?: boolean) => void;

/** Why a link is in the receipt although the sweep removes it. */
const LINK_ONLY = "a link, never followed: the sweep removes the link only, not what it points to";

interface Removal {
  file: string;
  size: number;
  location: Location;
  root: string;
  relative: string;
  store: StoreId;
  link: boolean;
  /** Removed in the first phase: a readability marker, or a link. */
  first: boolean;
}

/**
 * Removes one instance's part of the stores a raise of the class or `forget` sweeps, and returns
 * the receipt. Run it under the instance's lock; after an interruption, run it again.
 */
export function sweepInstance(instance: string, options: SweepOptions): SweepReceipt {
  if (!INSTANCE_NAME.test(instance)) throw new TypeError(`"${instance}" is not an instance name`);
  const target = instance.toLowerCase();
  const dryRun = Boolean(options.dryRun);
  const { sweeps: all, kept } = sweepPlan(options.reason, Boolean(options.profile));
  const only = options.stores;
  const sweeps = only ? all.filter((store) => only.includes(store)) : all;
  // The installation key is shared by every instance (each has its own salt): it is not counted as swept.
  const counts = new Map<StoreId, SweepCount>(sweeps.filter((store) => store !== "history-key").map((store) => [store, { store, files: 0, bytes: 0 }]));
  const skipped = new Map<string, SweepSkip>();
  /** Whether the sweep is about this path: with `within`, one of those or below one. */
  const wanted = (location: Location, relative: string): boolean => {
    if (!options.within) return true;
    const parts = relative.split("/");
    return parts.some((_part, i) => options.within?.has(pathKey({ location, path: parts.slice(0, i + 1).join("/") })));
  };
  /** Whether one of the paths of `within` lies below this one: what hides it there is reported, never removed. */
  const above = (location: Location, relative: string): boolean =>
    [...(options.within ?? [])].some((key) => key.startsWith(`${pathKey({ location, path: relative })}/`));
  const skip: Skip = (location, relative, why, shared = false) => {
    const key = pathKey({ location, path: relative });
    if (!skipped.has(key) && (wanted(location, relative) || above(location, relative)))
      skipped.set(key, { location, path: relative, why, ...(shared ? { shared } : {}) });
  };
  const mine = (owner: Ownership | undefined): boolean => owner?.instance?.toLowerCase() === target;
  const removals: Removal[] = [];
  const folders: string[] = [];
  const plan = (location: Location, root: string, store: StoreId, file: string, size: number, link: boolean, first: boolean): void => {
    const relative = path.relative(root, file).split(path.sep).join("/");
    if (!counts.has(store) || !wanted(location, relative)) return;
    removals.push({ file, size, location, root, relative, store, link, first });
  };

  /**
   * Collects the instance's files below `relative`, without following links: only the shared
   * folders and the instance's own paths are entered; `inside` is set below an instance's folder,
   * where a path no store owns is reported instead of left behind silently.
   */
  const walk = (location: Location, root: string, relative: string, inside: boolean): void => {
    const owner = ownerOf(location, relative);
    const own = mine(owner);
    if (!own && !(owner && "container" in owner && owner.instance === undefined)) {
      if (!owner && (inside || relative.includes("/"))) skip(location, relative, "no registered store owns it: not swept", !inside);
      return;
    }
    const file = path.join(root, ...relative.split("/"));
    let stat: Stats;
    try {
      stat = lstatSync(file);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") skip(location, relative, `cannot read it (${errorCode(error)}): not swept`);
      return;
    }
    const store = owner && "store" in owner ? owner.store : undefined;
    if (stat.isSymbolicLink()) {
      // A link (or a Windows junction) is never followed: what it points to is not this sweep's.
      if (store === undefined) skip(location, relative, "a link, never followed: nothing below it is swept");
      else if (own && counts.has(store)) {
        plan(location, root, store, file, stat.size, true, true);
        skip(location, relative, LINK_ONLY);
      }
      return;
    }
    if (stat.isDirectory()) {
      if (own) folders.push(file);
      let names: string[];
      try {
        names = readdirSync(file);
      } catch (error) {
        if (errorCode(error) !== "ENOENT") skip(location, relative, `cannot list it (${errorCode(error)}): nothing below it is swept`);
        return;
      }
      for (const name of names) walk(location, root, `${relative}/${name}`, inside || own);
      return;
    }
    if (own && store !== undefined) plan(location, root, store, file, stat.size, false, readabilityMarker(location, relative));
  };

  for (const top of ["history", "out", "knowledge", "state", "stories"]) walk("data", options.dataDir, top, false);
  if (options.cwd) walk("working", options.cwd, ".ai4snow", false);
  if (counts.has("profile")) {
    walk("config", options.configDir, "instances", false);
    const file = path.join(options.configDir, "default");
    const stat = lstatOrSkip(file, "config", "default", skip);
    if (stat?.isSymbolicLink()) skip("config", "default", "a link, never followed: not swept");
    else if (stat?.isFile()) {
      let named: string | undefined;
      try {
        named = readFileSync(file, "utf8").trim().toLowerCase();
      } catch (error) {
        skip("config", "default", `cannot read it (${errorCode(error)}): not swept`);
      }
      if (named === target) plan("config", options.configDir, "profile", file, stat.size, false, false);
    }
  }

  // Phase 1 makes every build unreadable (current.txt first); phase 2 removes the rest.
  const ordered = [
    ...removals.filter((removal) => removal.first && path.basename(removal.file) === "current.txt"),
    ...removals.filter((removal) => removal.first && path.basename(removal.file) !== "current.txt"),
    ...removals.filter((removal) => !removal.first),
  ];
  // Counted when it is gone (FIX-046); a dry run counts what it would remove.
  const tally = ({ store, size, link }: Removal): void => {
    const count = counts.get(store);
    if (!count) return;
    count.files++;
    count.bytes += link ? 0 : size;
  };
  if (dryRun) ordered.forEach(tally);
  else {
    for (const removal of ordered) {
      const { file, location, root, relative } = removal;
      options.beforeRemove?.(file);
      // The parents were links-free when planned; a swap since then must not redirect the removal.
      const swapped = swappedParent(root, file);
      if (swapped) {
        skip(location, relative, swapped);
        continue;
      }
      try {
        const went = removeFile(file);
        if (went.link && !removal.link) skip(location, relative, LINK_ONLY);
        tally({ ...removal, ...went });
      } catch (error) {
        // Gone already: nothing is left behind, and this sweep did not remove it.
        if (errorCode(error) !== "ENOENT") skip(location, relative, `cannot remove it (${errorCode(error)}): not swept`);
      }
    }
  }
  const attempts = counts.get("attempts");
  if (attempts) sweepAttempts(options.dataDir, target, dryRun, attempts, skip);
  if (!dryRun) {
    // Deepest first; a folder that still holds anything (a lock, another store) stays.
    for (const dir of folders.sort((a, b) => b.length - a.length)) {
      try {
        rmdirSync(dir);
      } catch {
        /* not empty */
      }
    }
  }
  const skips = [...skipped.values()];
  return { instance, reason: options.reason, dryRun, swept: [...counts.values()], kept, skipped: skips, complete: skips.length === 0 };
}

/** Removes a file, or a link without what it points to, and says what went, as it was then; ENOENT when it was gone already. */
function removeFile(file: string): { size: number; link: boolean } {
  const stat = lstatSync(file);
  if (stat.isDirectory()) throw Object.assign(new Error("a folder"), { code: "EISDIR" });
  retryFs(() => unlinkSync(file));
  return { size: stat.size, link: stat.isSymbolicLink() };
}

/** Why a removal must not go ahead: a folder between `root` and `file` is now a link or not a folder. */
function swappedParent(root: string, file: string): string | undefined {
  const parts = path
    .relative(root, path.dirname(file))
    .split(path.sep)
    .filter((part) => part !== "");
  let current = root;
  for (const part of parts) {
    current = path.join(current, part);
    try {
      const stat = lstatSync(current);
      if (!stat.isDirectory()) return "a folder above it changed into a link or a file since the plan: not swept";
    } catch (error) {
      return errorCode(error) === "ENOENT"
        ? "a folder above it is gone since the plan: not swept"
        : `cannot read a folder above it (${errorCode(error)}): not swept`;
    }
  }
  return undefined;
}

/** lstat, or undefined: absent (ENOENT) quietly, any other failure recorded as skipped. */
function lstatOrSkip(file: string, location: Location, relative: string, skip: Skip): Stats | undefined {
  try {
    return lstatSync(file);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") skip(location, relative, `cannot read it (${errorCode(error)}): not swept`);
    return undefined;
  }
}

/**
 * Drops the instance's entries from the attempt guard's shared file, and the temporary files that
 * a crashed writer left beside it, which can hold them too (FIX-046). Only a real `state/` folder
 * and a real file are read and rewritten (never through a link). The read, the change and the
 * rename happen under the lock the guard's own writer takes, so no save of another instance's run
 * is lost; the rewrite goes through a new temporary file (`wx`).
 */
function sweepAttempts(dataDir: string, instance: string, dryRun: boolean, count: SweepCount, skip: Skip): void {
  count.entries = 0;
  const dir = path.join(dataDir, "state");
  const folder = lstatOrSkip(dir, "data", "state", skip);
  if (!folder) return;
  if (!folder.isDirectory()) {
    skip("data", "state", folder.isSymbolicLink() ? "a link, never followed: nothing below it is swept" : "not a folder: not swept");
    return;
  }
  const present = (): string[] => {
    try {
      return readdirSync(dir).filter((name) => name === "attempts.json" || ATTEMPTS_TEMP.test(name));
    } catch {
      return []; // the walk of the state folder has reported it
    }
  };
  if (!present().length) return;
  const sweep = (held: () => boolean): void => {
    for (const name of present().filter((entry) => ATTEMPTS_TEMP.test(entry))) sweepLeftover(path.join(dir, name), dryRun, count, held, skip);
    count.entries = rewriteAttempts(path.join(dir, "attempts.json"), instance, dryRun, count, held, skip);
  };
  if (dryRun) return sweep(() => true);
  try {
    withAttemptsLock(dataDir, (lock) => sweep(() => lock.held()));
  } catch (error) {
    const why = error instanceof LockBusyError ? "another command holds its lock" : `cannot lock it (${errorCode(error)})`;
    skip("data", "state/attempts.json", `${why}: the attempt guard's entries are not swept`);
  }
}

/** Removes a temporary file no writer is using (the caller holds the lock), or the link in its place. */
function sweepLeftover(file: string, dryRun: boolean, count: SweepCount, held: () => boolean, skip: Skip): void {
  const relative = `state/${path.basename(file)}`;
  const stat = lstatOrSkip(file, "data", relative, skip);
  if (!stat) return;
  if (stat.isDirectory()) return skip("data", relative, "not a file: not swept");
  if (stat.isSymbolicLink()) skip("data", relative, LINK_ONLY);
  try {
    removeHeld(file, dryRun ? stat : undefined, count, held);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") skip("data", relative, `cannot remove it (${errorCode(error)}): not swept`);
  }
}

/** Removes a file of the guard while its lock is held, and counts it; with `planned`, a dry run, it counts only. */
function removeHeld(file: string, planned: Stats | undefined, count: SweepCount, held: () => boolean): void {
  if (!planned && !held()) throw lockLost(); // the file may be the next holder's
  const { size, link } = planned ? { size: planned.size, link: planned.isSymbolicLink() } : removeFile(file);
  count.files++;
  count.bytes += link ? 0 : size;
}

const lockLost = (): Error => Object.assign(new Error("the lock was lost"), { code: "ELOCKLOST" });

/**
 * Rewrites attempts.json without the instance's entries and returns how many went. A file that is
 * no JSON object is removed whole: it may still hold the instance's keys, and the guard starts over
 * on one anyway (attempts.ts).
 */
function rewriteAttempts(file: string, instance: string, dryRun: boolean, count: SweepCount, held: () => boolean, skip: Skip): number {
  const stat = lstatOrSkip(file, "data", "state/attempts.json", skip);
  if (!stat) return 0;
  if (!stat.isFile()) {
    skip("data", "state/attempts.json", stat.isSymbolicLink() ? "a link, never followed: the attempt guard's entries are not swept" : "not a file: not swept");
    return 0;
  }
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (errorCode(error) !== "ENOENT") skip("data", "state/attempts.json", `cannot read it (${errorCode(error)}): the attempt guard's entries are not swept`);
    return 0;
  }
  let state: unknown;
  try {
    state = JSON.parse(text);
  } catch {
    /* removed below */
  }
  if (!state || typeof state !== "object" || Array.isArray(state)) {
    try {
      removeHeld(file, dryRun ? stat : undefined, count, held);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") skip("data", "state/attempts.json", `cannot remove it (${errorCode(error)}): not swept`);
    }
    return 0;
  }
  const record = state as Record<string, unknown>;
  const theirs = Object.keys(record).filter((key) => key.split("\n")[0]?.toLowerCase() === instance);
  if (!theirs.length || dryRun) return theirs.length;
  for (const key of theirs) delete record[key];
  const temp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(record)}\n`, { mode: 0o600, flag: "wx" });
    if (!held()) throw lockLost();
    retryFs(() => renameSync(temp, file));
    return theirs.length;
  } catch (error) {
    try {
      rmSync(temp, RM);
    } catch {
      /* the skip below says the entries stay */
    }
    skip("data", "state/attempts.json", `cannot rewrite it (${errorCode(error)}): the attempt guard's entries are not swept`);
    return 0;
  }
}
