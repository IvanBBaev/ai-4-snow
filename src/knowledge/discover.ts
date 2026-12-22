// Builds (or rebuilds) an instance's knowledge base in one signed-in session, holding the
// instance lock so two discovers never build the same instance at once: its TTL is the session's
// deadline plus 60 s, renewed before each page and before the publish, so a discover that died
// frees it at its TTL at the latest, and one that lost it stops before its next write (B-022).
// Pages stream to the staging folder with a checkpoint after each one (staging.ts): an
// interrupted discover can be continued with `resume`, as long as the instance, its build and the
// dataset specs are the same. A resume across a changed instance_name or instance_id on the same
// host (a clone or reset) stops: the staged rows are deleted, nothing is published, and the
// identity read is recorded as after a run when the current build is of that host (live.json,
// STALE.md; FIX-021). Each script it posts has 120 s: a page past it is cancelled and the
// discover stops at its checkpoint, never retrying on its own (B-233). Once its first script is
// sent, its progress line (a terminal only, never with --quiet) says so once, with the early
// line's advice not to start it again (B-023).
// With `incremental`, only the rows changed since the current build are read and merged into
// it, and the code metadata is read in full (incremental.ts). A dataset whose merged rows then
// diverge from the instance's is read again in full, alone, and an optional one whose read failed
// keeps the build's rows (B-329); a change of the store applications, the plugins, the build tag,
// the identity, the host or domain separation makes it a full discover. Every new build starts its
// page cache from the previous build's pages (carryPages, KNW-13).
// A discover, full or not, that read what the current build holds publishes nothing (B-330): the
// build stays, confirmed.json keeps the time, the last full read and the watermarks, and the
// identity read is recorded as after a run, so a STALE.md that it contradicts goes.

import path from "node:path";
import type { InstanceProfile } from "../config.js";
import { acquireLock, LOCK_GRACE_MS, LockBusyError, LockLostError, namedHolder, takenOverText, type Lock, type LockInfo, type LockOptions } from "../lock.js";
import { sentLine } from "../flags/timeout.js";
import { MASK_VERSION } from "../mask/index.js";
import type { NetworkCause } from "../net-errors.js";
import { freshAttribution, type Attribution, type LiveIdentity, type Precondition } from "../protocol.js";
import {
  failureDetail,
  HOOK_FAILURES,
  withExecutor,
  type FailureDetail,
  type FailureKind,
  type PostHooks,
  type PostInfo,
  type Ran,
  type ScriptExecutor,
  type SessionOutcome,
} from "../runner.js";
import type { FetchLike } from "../session.js";
import {
  DATASETS,
  datasetsFor,
  extractInto,
  ExtractError,
  ProductionRefused,
  instanceInfo,
  SESSION_DOMAINS,
  skippedWarning,
  type DatasetSpec,
  type DomainReading,
  type InstanceInfo,
  type PageTarget,
} from "./extract.js";
import { voidCapability } from "./capabilities.js";
import type { InstanceIdentity } from "./identity.js";
import { assessStaleness, DEFAULT_KB_FULL_EVERY_DAYS, dropCopiedFalse, instanceKey, liveRecord, recordLive, staleMarkdown } from "./identity.js";
import {
  carriedWarning,
  carryFailed,
  codeMetadataRead,
  incrementalSpecs,
  mergeIncremental,
  planIncremental,
  rawFiles,
  readSpecs,
  refreshMeta,
  shortReads,
  type FullRead,
  type IncrementalPlan,
} from "./incremental.js";
import { dropOlderNames, readConfirmed, withConfirmed } from "./lineage.js";
import { carryPages } from "./pages/cache.js";
import { pageContext } from "./pages/core.js";
import { PersonMasking } from "./person-masking.js";
import { FIELDS, TABLES, withPersons } from "./persons.js";
import {
  discardStaging,
  hasCheckpoint,
  maskingReason,
  purgeStaleStaging,
  Staging,
  stagedByAnother,
  stagedMasking,
  stagedMode,
  type ResumePoint,
} from "./staging.js";
import {
  currentBuild,
  heldFor,
  holderNoun,
  knowledgeDir,
  lockFile,
  purgeOtherMasking,
  readIdentity,
  readMeta,
  refreshKnowledgeFrom,
  type KnowledgeLockPurpose,
  type KnowledgeMeta,
  type Snapshot,
  type WriteHooks,
  type WrittenKnowledge,
} from "./store.js";

/** How the rows of a new build were read. */
export interface RefreshResult {
  mode: "full" | "incremental";
  /** incremental: the build the changed rows were merged into. */
  base?: string;
  /** incremental: the changed rows read into the datasets that merged, without the rows of `readInFull` and `fallback`. */
  changed?: number;
  /** incremental: the datasets read in full all the same, their rows replaced (B-328). */
  readInFull?: FullRead[];
  /** incremental: the datasets whose merged rows diverged from the instance's, read again in full, their rows replaced (B-329). */
  fallback?: FullRead[];
  /** full after --incremental: why the refresh read everything. */
  reason?: string;
}

/** Pages of the previous build carried into the new one (pages/cache.ts carryPages), as counts. */
export interface PagesResult {
  copied: number;
  rendered: number;
  dropped: number;
}

export type DiscoverResult =
  | {
      ok: true;
      dir: string;
      meta: KnowledgeMeta;
      identity?: InstanceIdentity;
      /** False when the current build already held what was read (B-330): `dir` and `meta` are that build's. */
      published: boolean;
      /** Set when the run continued an interrupted discover: where it picked up. */
      resumedAt?: ResumePoint;
      refresh: RefreshResult;
      /** Set when the previous build had cached pages. */
      pages?: PagesResult;
      warnings?: string[];
    }
  | ({
      ok: false;
      failure: FailureKind | "extract" | "busy";
      message: string;
      /** precondition: the refusal that stopped it before any page (B-268). */
      precondition?: Precondition;
      /** A production refusal's: the identity its answer reported, for the class record (FIX-263). Not printed. */
      live?: LiveIdentity;
      /** Only with a precondition or a POST hook's refusal (FIX-080): "unknown" once a script of the session was sent. */
      ran?: Ran;
      cause?: NetworkCause;
      /** busy: when the command holding the instance's knowledge lock took it: a discover, a purge or a change of the data class, as the message names it (FIX-054, FIX-282). */
      startedAt?: string;
      /** The pages stored so far are kept: `discover --resume` continues from the last one. */
      resumable?: boolean;
      warnings?: string[];
    } & FailureDetail);

const DISCOVER_TIMEOUT_MS = 30 * 60_000;
/** Each script a discover posts, its pages included, has its own deadline (B-233, OD-23 Q6): the session aborts past it, with one cancel. */
const DISCOVER_PAGE_TIMEOUT_MS = 120_000;
/** The instance lock's TTL: the session's deadline plus the grace (B-022), renewed before each page and before the publish. */
export const DISCOVER_LOCK_TTL_MS = DISCOVER_TIMEOUT_MS + LOCK_GRACE_MS;

export interface DiscoverOptions {
  progress?: (line: string) => void;
  fetchImpl?: FetchLike;
  /** Data folder; defaults to dataHome(). */
  home?: string;
  /** Dataset specs; tests shrink the page size. */
  datasets?: DatasetSpec[];
  /** Aborts the scan from outside (SIGINT/SIGTERM/SIGHUP). */
  signal?: AbortSignal;
  /** Lock clock, liveness check, file calls and the race hook; tests inject them. */
  lock?: LockOptions;
  hooks?: WriteHooks;
  /** Sign in even within the auth backoff window. */
  retryAuth?: boolean;
  /** Clock of the auth backoff (default Date.now). */
  now?: () => number;
  /** Continue an interrupted discover from its checkpoint (same host, instance, build and specs). */
  resume?: boolean;
  /** Read only the rows changed since the current build, and code metadata in full, when that is safe (B-802, B-328). */
  incremental?: boolean;
  /** The full re-read interval in days (default 30): an incremental refresh never builds on an older full discover. */
  fullEveryDays?: number;
  /**
   * Hooks around every script POST of the session, the info script's and each page's (FIX-079). The
   * early line (B-023) stays beside an `onPostSent` given here. A `session` of its own gets none.
   */
  postHooks?: PostHooks;
  /** Opens the signed-in session (default withExecutor); tests hand in a fake executor. */
  session?: <T>(work: (executor: ScriptExecutor) => Promise<T>) => Promise<SessionOutcome<T>>;
  /**
   * The trailer every posted script carries (B-257): the discover's history id, reason and
   * ticket; an id of its own when omitted.
   */
  attribution?: Attribution;
  /**
   * The domains a domain-separated instance is read in, and whether domain names are kept
   * (B-340): by default the session's domains and no names. `scope: "all"` is `discover
   * --all-domains`, which the CLI allows only after the class check; its reason goes to meta.json.
   */
  domains?: DomainReading;
  /**
   * Whether the conditions are stored with the literals that identify a person masked (B-292): asked once the instance has said who
   * it is, and again before the build is written, since the class may have gone up meanwhile. By default they are.
   */
  maskPersons?: (live: InstanceInfo) => boolean;
  /** `domains.scope: "all"`: the reason the person gave, recorded in meta.json. */
  domainsReason?: string;
}

export async function discover(profile: InstanceProfile, options: DiscoverOptions = {}): Promise<DiscoverResult> {
  const { home } = options;
  let lock: Lock;
  try {
    // The data folder (knowledge/<instance>/lock below it) names the path of an I/O failure.
    const root = path.dirname(path.dirname(knowledgeDir(profile.name, home)));
    lock = acquireLock(lockFile(profile.name, home), {
      ttlMs: DISCOVER_LOCK_TTL_MS,
      root,
      waitMs: BRIEF_HOLD_WAIT_MS,
      waitsFor: (holder) => heldFor(holder) !== "discover",
      ...options.lock,
      purpose: "discover" satisfies KnowledgeLockPurpose,
    });
  } catch (error) {
    if (!(error instanceof LockBusyError)) throw error;
    return busy(profile.name, error.holder);
  }
  const warnings = lock.tookOver ? [`took over a stale lock of ${holderNoun(heldFor(lock.tookOver))}${takenOverText(lock.tookOver)}`] : [];
  try {
    const result = await discoverLocked(profile, options, lock);
    return warnings.length ? { ...result, warnings: [...warnings, ...(result.warnings ?? [])] } : result;
  } catch (error) {
    if (!(error instanceof LockLostError)) throw error;
    return lostLock(profile.name, error, warnings, knowledgeDir(profile.name, home));
  } finally {
    lock.release();
  }
}

/** How long a discover waits for a purge or a class change to release the instance lock (FIX-054); another discover's lock is busy at once. */
const BRIEF_HOLD_WAIT_MS = 5000;

/** What a purge or a change of the data class does while it holds the instance lock, as the messages name it (FIX-054). */
const OTHER_HOLDS: Record<Exclude<KnowledgeLockPurpose, "discover">, { doing: string; tookIt: string }> = {
  purge: { doing: "is deleting its builds masked by an older version", tookIt: "to delete builds masked by an older version" },
  class: { doing: "is changing its data class", tookIt: "to change its data class" },
};

/** A discover that met the instance lock held: by another discover, or by a purge or a change of the data class still holding it after BRIEF_HOLD_WAIT_MS. Nothing was sent. */
function busy(name: string, holder: LockInfo): DiscoverResult {
  const { startedAt, pid } = namedHolder(holder);
  const purpose = heldFor(holder);
  const held = startedAt ? `has held the knowledge lock of "${name}" since ${startedAt}` : `holds the knowledge lock of "${name}"`;
  const message =
    purpose === "discover"
      ? `another discover of "${name}" ${startedAt ? `has been running since ${startedAt}` : "is running"}${pid ? ` (process ${pid})` : ""}; nothing was sent. Wait for it to finish, then check: ai-4-snow kb status -i ${name}`
      : `another ai-4-snow command${pid ? ` (process ${pid})` : ""} ${held} and ${OTHER_HOLDS[purpose].doing}; nothing was sent. Run the discover again in a moment.`;
  return { ok: false, failure: "busy", message, ...(startedAt ? { startedAt } : {}) };
}

/**
 * A discover whose instance lock expired or was taken over: it stopped before its next write, so
 * nothing of it was published, and the staged pages are left to whoever holds the lock now. The
 * resume it offers follows the rows staged under `knowledge` (B-329), as failed() does. A purge or
 * a change of the data class that took the lock over is named as such (FIX-054): neither runs a
 * discover, so this one is run again; a raise of the class removes the staged pages with the builds,
 * so after a change of the class no resume is offered.
 */
function lostLock(name: string, error: LockLostError, warnings: string[], knowledge: string): DiscoverResult {
  const { holder } = error;
  const { startedAt, pid } = namedHolder(holder);
  const known = [...(pid ? [`process ${pid}`] : []), ...(startedAt ? [`started ${startedAt}`] : [])].join(", ");
  const resume = `ai-4-snow discover -i ${name} --resume${stagedMode(knowledge) === "incremental" ? " --incremental" : ""}`;
  const purpose = holder ? heldFor(holder) : undefined;
  const tookIt = (doing: string): string =>
    `another ai-4-snow command${known ? ` (${known})` : ""} took the knowledge lock of "${name}" over ${doing} after this discover held it past its TTL (the process was paused or stalled); this one stopped before its next write and published nothing`;
  const message =
    purpose === undefined
      ? `this discover held the instance lock of "${name}" past its TTL (the process was paused or stalled), so it stopped before its next write and published nothing. Run it again; --resume continues from the last stored page: ${resume}`
      : purpose === "discover"
        ? `another discover of "${name}"${known ? ` (${known})` : ""} took the instance lock over after this discover held it past its TTL; this one stopped before its next write and published nothing. Wait for that discover to finish, then check: ai-4-snow kb status -i ${name}`
        : purpose === "purge"
          ? `${tookIt(OTHER_HOLDS.purge.tookIt)}. Run it again in a moment; --resume continues from the last stored page: ${resume}`
          : `${tookIt(OTHER_HOLDS.class.tookIt)}, and the pages it staged may be gone with the change. Run the discover again in a moment.`;
  return { ok: false, failure: "busy", message, ...(startedAt ? { startedAt } : {}), ...(warnings.length ? { warnings } : {}) };
}

/** The staging folder as extractInto's target, renewing the instance lock before each page it writes (B-022); `persons` masks the pages first. */
function fencedPages(staging: Staging, lock: Lock, persons?: PersonMasking): PageTarget {
  const target: PageTarget = {
    state: (file) => staging.state(file),
    page: (file, rows, state) => {
      lock.renew();
      staging.page(file, rows, state);
    },
    skip: (file, reason, missing) => {
      lock.renew();
      staging.skip(file, reason, missing);
    },
  };
  return persons?.target(target) ?? target;
}

/** The specs with each dataset staged again for a full read (Staging.refill, B-329) read without `since`. */
function inFull(specs: DatasetSpec[], staging: Staging): DatasetSpec[] {
  const again = new Set(staging.fallbacks().map(({ dataset }) => dataset));
  if (!again.size) return specs;
  return specs.map((spec) => {
    if (!again.has(spec.file)) return spec;
    const { since: _since, ...full } = spec;
    return full;
  });
}

/** The session's hooks: the given ones, with `early` before their onPostSent. A throw of one never keeps the other from its call. */
function hooksWith(early: (post: PostInfo) => void, given: PostHooks = {}): PostHooks {
  // By name, never spread: a fill may be a class instance, whose methods a spread drops.
  const { beforePost, onPostSent, pollStop } = given;
  if (!onPostSent) return { beforePost, pollStop, onPostSent: early };
  return {
    beforePost,
    pollStop,
    // Async, so that the runner also hears of a rejection when `early` threw.
    onPostSent: async (post) => {
      try {
        early(post);
      } finally {
        await onPostSent(post);
      }
    },
  };
}

async function discoverLocked(profile: InstanceProfile, options: DiscoverOptions, lock: Lock): Promise<DiscoverResult> {
  const { progress = () => undefined, fetchImpl, home, datasets = DATASETS, hooks, signal, retryAuth, now, resume, incremental } = options;
  const reading = options.domains ?? SESSION_DOMAINS;
  /** Asked twice (DiscoverOptions.maskPersons); no answer counts as yes, so nothing is kept unmasked because the question failed. */
  const maskPersons = (live: InstanceInfo): boolean => {
    try {
      return options.maskPersons?.(live) ?? true;
    } catch {
      return true;
    }
  };
  // Every script of a discover that reads every domain says so in its trailer (domains=all), whoever calls it.
  const given = options.attribution ?? freshAttribution("discover");
  const attribution: Attribution = reading.scope === "all" ? { ...given, domains: "all" } : given;
  const started = Date.now();
  const root = knowledgeDir(profile.name, home);
  const host = new URL(profile.baseUrl).host;
  // B-023: once its first script is sent, the progress line says so and gives the early line's advice, once.
  let told = false;
  const session = {
    timeoutMs: DISCOVER_TIMEOUT_MS,
    postTimeoutMs: DISCOVER_PAGE_TIMEOUT_MS,
    postHooks: hooksWith((post) => {
      if (told) return;
      told = true;
      progress(sentLine("discover", attribution.id, post.at, DISCOVER_TIMEOUT_MS));
    }, options.postHooks),
    ...(fetchImpl ? { fetchImpl } : {}),
    ...(signal ? { signal } : {}),
    ...(home ? { home } : {}),
    ...(retryAuth ? { retryAuth } : {}),
    ...(now ? { now } : {}),
  };
  // B-250, OD-36: rows an older masking left go before anything is read, also when this
  // discover fails: staged rows (never resumed) and every build but the current one, which
  // stays until this discover replaces it. A newer version's are left alone; resuming its rows
  // is refused before anything is sent (a plain discover starts over, as always).
  const staged = stagedMasking(root);
  if (resume && staged !== undefined && staged > MASK_VERSION) {
    return {
      ok: false,
      failure: "extract",
      message: `cannot resume: ${maskingReason(staged)}. Nothing was sent and the staged rows are kept: update ai-4-snow to resume them, or run discover without --resume to start over`,
    };
  }
  const stale = purgeStaleStaging(root);
  const purged = purgeOtherMasking(profile.name, home);
  if (purged.length) progress(`deleted ${purged.length} build(s) masked by an older version`);
  // Resolved once: the lock keeps another discover from publishing meanwhile.
  const previous = currentBuild(profile.name, home);
  const stored = previous ? readMeta(profile.name, home, previous) : undefined;
  // With what the last unchanged discover recorded: the plan counts from its full read and its watermarks (B-330).
  const previousMeta = previous && stored ? withConfirmed(stored, readConfirmed(root, previous.id)) : undefined;
  const notes: string[] = stale && resume ? [`cannot resume: ${stale}, and they were deleted; starting from the first page`] : [];
  try {
    dropOlderNames(root, MASK_VERSION, () => lock.renew());
  } catch (error) {
    notes.push(`the names that an older masking left in the list of builds were not removed: ${errorText(error)}`);
  }
  const resuming = Boolean(resume) && !stale;
  const open = options.session ?? (<T>(work: (executor: ScriptExecutor) => Promise<T>) => withExecutor(profile, session, work));
  const outcome = await open(async (executor) => {
    try {
      const info = await instanceInfo(executor, attribution);
      // FIX-005: at once, so it holds however this discover ends, and a probe made meanwhile keeps its record.
      try {
        voidCapability(root, liveRecord(host, (now ?? Date.now)(), info.build, info));
      } catch (error) {
        notes.push(`capability record not voided: ${errorText(error)}`);
      }
      // FIX-221: at once too, so that however this discover ends, --raw never goes by a `false` this reading does not show
      // to be of this instance.
      dropCopiedProduction(root, host, info, (now ?? Date.now)(), notes);
      // FIX-021: before any page, rows another instance staged on this host (a clone or reset) stop the resume.
      if (resuming && stagedByAnother(root, host, info)) return { another: true as const, info };
      // A domain-separated instance reads the domain columns and the domains (B-611), in the
      // session's domains unless the discover opted into every domain (B-340).
      const persons = maskPersons(info);
      const domainSpecs = datasetsFor(info, datasets, reading);
      const specs = persons ? withPersons(domainSpecs) : domainSpecs;
      let refresh: RefreshResult = { mode: "full" };
      let plan: IncrementalPlan | undefined;
      if (incremental) {
        const planned = planIncremental({
          base: previous,
          meta: previousMeta,
          host,
          info,
          specs,
          now: (now ?? Date.now)(),
          fullEveryDays: options.fullEveryDays ?? DEFAULT_KB_FULL_EVERY_DAYS,
        });
        if ("reason" in planned) {
          refresh = { mode: "full", reason: planned.reason };
          progress(`reading everything: ${planned.reason}`);
        } else plan = planned;
      }
      let read = plan ? incrementalSpecs(specs, plan) : specs;
      lock.renew();
      const opened = Staging.open(root, { host, info, datasets: read, resume: resuming, ...(plan ? { base: plan.base.id } : {}) });
      if (opened.notice) notes.push(opened.notice);
      if (opened.resumed) progress(`resuming at ${opened.resumed.dataset} page ${opened.resumed.page}`);
      let staging = opened.staging;
      let resumedAt = opened.resumed;
      // B-329: a dataset that the interrupted refresh had begun to read again in full is read in full.
      read = inFull(read, staging);
      let masking = persons ? new PersonMasking(staging, read, plan) : undefined;
      let warnings = await extractInto(executor, fencedPages(staging, lock, masking), attribution, progress, read, { host });
      if (plan) {
        let merged = mergeIncremental(staging, read, plan);
        if (!("reason" in merged)) merged = masking?.settleMerged() ?? merged;
        if (!("reason" in merged) && merged.diverged.length) {
          // B-329: a dataset whose merged rows diverge from the instance's is read again in full, in this discover; no other is.
          for (const { dataset, reason } of merged.diverged) {
            progress(`reading ${dataset} again in full (${reason})`);
            staging.refill(dataset, reason);
          }
          read = inFull(read, staging);
          const again = new Set(merged.diverged.map(({ dataset }) => dataset));
          // Its pages are masked as they come, as on a full read (B-292); one of the dictionary's changes what the others mask.
          masking = persons ? new PersonMasking(staging, read, plan) : undefined;
          lock.renew();
          const more = await extractInto(
            executor,
            fencedPages(staging, lock, masking),
            attribution,
            progress,
            read.filter(({ file }) => again.has(file)),
            { host },
          );
          warnings = [...warnings, ...more];
        }
        // The dictionary was read again, in this discover or in the one it resumes: what the others mask is settled by it.
        if (masking && !("reason" in merged) && staging.fallbacks().some(({ dataset }) => dataset === TABLES || dataset === FIELDS)) {
          const settled = masking.settleMerged();
          if (settled) merged = settled;
          else masking.maskStaged();
        }
        if ("reason" in merged) {
          progress(`reading everything: ${merged.reason}`);
          refresh = { mode: "full", reason: merged.reason };
          plan = undefined;
          resumedAt = undefined;
          read = specs;
          lock.renew();
          staging = Staging.open(root, { host, info, datasets: read }).staging;
          masking = persons ? new PersonMasking(staging, read) : undefined;
          warnings = await extractInto(executor, fencedPages(staging, lock, masking), attribution, progress, read, { host });
        } else {
          const base = plan.base.id;
          const carried = carryFailed(staging, read, plan);
          for (const { dataset, reason } of carried) {
            warnings = warnings.map((warning) => (warning === skippedWarning(dataset, reason) ? carriedWarning(dataset, reason, base) : warning));
          }
          // Rows carried from the base build are masked by this build's dictionary (B-292), as if they had been read.
          if (carried.length) masking?.maskStaged(new Set(carried.map(({ dataset }) => dataset)));
          const readInFull = codeMetadataRead(staging, read);
          const fallback = staging.fallbacks();
          refresh = {
            mode: "incremental",
            base,
            changed: merged.changed,
            ...(readInFull.length ? { readInFull } : {}),
            ...(fallback.length ? { fallback } : {}),
          };
        }
      }
      return { info, staging, read, plan, refresh, resumedAt, persons, warnings: [...warnings, ...shortReads(staging, read), ...(masking?.warnings() ?? [])] };
    } catch (error) {
      if (error instanceof ProductionRefused) return { production: error.message, ...(error.live ? { live: error.live } : {}) };
      if (error instanceof ExtractError) return { error: error.message };
      // Carried out of the session (which would read it as a session failure) and reported by discover().
      if (error instanceof LockLostError) return { lost: error };
      throw error;
    }
  });
  notes.push(...(outcome.warnings ?? []));
  const withNotes = (result: DiscoverResult): DiscoverResult => (notes.length ? { ...result, warnings: [...notes, ...(result.warnings ?? [])] } : result);
  const failed = (result: Extract<DiscoverResult, { ok: false }>): DiscoverResult => {
    if (!hasCheckpoint(root)) return withNotes(result);
    return withNotes({
      ...result,
      resumable: true,
      // B-329: as the rows were staged: rows of a full read, also one that --incremental began, resume without it.
      ...(result.hint ? {} : { hint: `ai-4-snow discover -i ${profile.name} --resume${stagedMode(root) === "incremental" ? " --incremental" : ""}` }),
    });
  };
  if (!outcome.ok)
    return failed({
      ok: false,
      failure: outcome.failure,
      message: outcome.message,
      ...failureDetail(outcome),
      ...(outcome.cause ? { cause: outcome.cause } : {}),
      ...(outcome.precondition ? { precondition: outcome.precondition } : {}),
      ...(outcome.precondition || (HOOK_FAILURES as readonly string[]).includes(outcome.failure) ? { ran: outcome.ran } : {}),
    });
  if ("lost" in outcome.value) throw outcome.value.lost;
  if ("production" in outcome.value) {
    return withNotes({
      ok: false,
      failure: "precondition",
      ran: "no",
      message: outcome.value.production ?? "",
      precondition: { kind: "production", message: outcome.value.production ?? "" },
      ...("live" in outcome.value && outcome.value.live ? { live: outcome.value.live } : {}),
    });
  }
  if ("error" in outcome.value) return failed({ ok: false, failure: "extract", message: outcome.value.error ?? "" });
  if ("another" in outcome.value) {
    // Its writes are fenced as every other (B-022): a discover that lost the lock deletes and records nothing.
    lock.renew();
    // Never through failed(): rows an open handle keeps are not offered for --resume either.
    const deleted = discardStaging(root);
    const current = previous && previousMeta ? { build: previous, meta: previousMeta } : undefined;
    recordLiveIdentity(profile.name, home, host, outcome.value.info, (now ?? Date.now)(), current, notes);
    return withNotes({
      ok: false,
      failure: "extract",
      message: `cannot resume: the instance behind profile "${profile.name}" no longer matches the one the interrupted discover read (clone or reset suspected). Its staged rows ${deleted ? "were deleted" : "could not all be deleted"} and nothing was published. The user should re-check the profile's credentials and data class (it may now hold another instance's data), then run a full discover: ai-4-snow discover -i ${profile.name}`,
    });
  }
  const { info, staging, plan, refresh, resumedAt, warnings } = outcome.value;
  let { read, persons } = outcome.value;
  let written: WrittenKnowledge;
  try {
    if (!persons && maskPersons(info)) {
      // The class went up while the rows were read: what is staged is masked before it is kept.
      persons = true;
      read = withPersons(read);
      lock.renew();
      try {
        const masking = new PersonMasking(staging, read, plan);
        masking.maskStaged();
        warnings.push(...masking.warnings());
      } catch (error) {
        // The rows stand there as another class keeps them, and the class masks them now: they go.
        staging.remove();
        throw error;
      }
    }
    const source = {
      info,
      warnings,
      rows: (file: string) => staging.rows(file),
      raw: rawFiles(staging, read),
      refresh: refreshMeta(staging, read, plan),
      specs: readSpecs(staging, read),
      domainScope: reading.scope,
      domainNames: reading.names,
      maskedPersons: persons,
      ...(reading.scope === "all" && options.domainsReason ? { domainScopeReason: options.domainsReason } : {}),
    };
    written = refreshKnowledgeFrom(profile.name, host, source, Date.now() - started, home, {
      ...hooks,
      fence: () => lock.renew(),
      // A discover that lost the lock publishes nothing.
      beforePublish: (id) => {
        lock.renew();
        hooks?.beforePublish?.(id);
      },
      notice: (message) => {
        notes.push(message);
        hooks?.notice?.(message);
      },
    });
    staging.remove();
  } catch (error) {
    if (!(error instanceof ExtractError)) throw error;
    // Implausible knowledge: resuming the complete extraction would only rebuild it.
    staging.remove();
    return withNotes({ ok: false, failure: "extract", message: error.message });
  }
  const { build, meta, published } = written;
  // The identity just read stands over an older record that contradicted the build that stays; the production flag stays.
  if (!published) recordLiveIdentity(profile.name, home, host, info, (now ?? Date.now)(), { build, meta }, notes, { keepProduction: true });
  const identity = readIdentity(profile.name, home, build);
  const carried =
    published && previous && previousMeta ? carryForward(profile.name, home, { build: previous, meta: previousMeta }, { build, meta }, notes) : undefined;
  return withNotes({
    ok: true,
    dir: build.dir,
    meta,
    published,
    ...(identity ? { identity } : {}),
    ...(resumedAt ? { resumedAt } : {}),
    refresh,
    ...(carried ? { pages: carried } : {}),
  });
}

/** Carries the previous build's cached pages into the new build; best effort: a failure is a note, never a failed discover. */
function carryForward(
  instance: string,
  home: string | undefined,
  previous: { build: Snapshot; meta: KnowledgeMeta },
  next: { build: Snapshot; meta: KnowledgeMeta },
  notes: string[],
): PagesResult | undefined {
  try {
    const source = (build: Snapshot, meta: KnowledgeMeta) => ({ instance, home, build, context: pageContext(meta, readIdentity(instance, home, build)) });
    const carried = carryPages(source(previous.build, previous.meta), source(next.build, next.meta));
    return carried && { copied: carried.copied.length, rendered: carried.rendered.length, dropped: carried.dropped.length };
  } catch (error) {
    notes.push(`the cached pages of build ${previous.build.id} were not carried forward: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

/**
 * After a clone stop (FIX-021), or a discover that published nothing (B-330), what a run records (B-312, markLive in cli.ts): the identity the
 * instance reported goes to live.json, and the current build is judged by it, so STALE.md and
 * `kb` flag a build of the other instance at once. Nothing without a current build, nor for a
 * build of another host: assessStaleness ignores such a record, and writing it would delete the
 * STALE.md of a clone recorded for the build's own host. Best effort, as after a run: a failure
 * is a note, never another outcome. With `keepProduction` (a discover that published nothing), the
 * production flag `--raw` goes by stays as live.json holds it, but for a `false` this reading does not
 * show to be of the same instance, which the info read dropped already (FIX-221): discover's own reading
 * of the flag is kept only as a refusal (FIX-162).
 */
function recordLiveIdentity(
  instance: string,
  home: string | undefined,
  host: string,
  info: InstanceInfo,
  at: number,
  current: { build: Snapshot; meta: KnowledgeMeta } | undefined,
  notes: string[],
  { keepProduction = false }: { keepProduction?: boolean } = {},
): void {
  if (!current || !sameInstanceKey(host, current.meta.host)) return;
  try {
    const live = liveRecord(host, at, info.build, { instanceName: info.instanceName, instanceId: info.instanceId });
    const identity = readIdentity(instance, home, current.build);
    const stale = assessStaleness({ meta: current.meta, identity, live, now: at });
    const key = identity?.key ?? instance;
    const text = stale ? staleMarkdown(instance, key, host, current.meta.buildId || current.build.id, stale) : undefined;
    recordLive(knowledgeDir(instance, home), live, text, current.meta.host, keepProduction);
  } catch (error) {
    notes.push(`knowledge marker not written: ${errorText(error)}`);
  }
}

/**
 * After a discover's info read (FIX-221): a `false` that the host's record holds and this reading does not show to be of
 * the same instance goes, stamped with the time of the reading, so `--raw` is refused until a wrapped run reads the flag
 * on this instance. Best effort, as FIX-005's voiding beside it: a failure is a note that says so, never another outcome.
 */
function dropCopiedProduction(root: string, host: string, info: InstanceInfo, at: number, notes: string[]): void {
  const live = liveRecord(host, at, info.build, { instanceName: info.instanceName, instanceId: info.instanceId });
  if (!live) return;
  try {
    dropCopiedFalse(root, live);
  } catch (error) {
    notes.push(
      `a production flag read on another instance may still be in live.json (${errorText(error)}): before run --raw, run a wrapped script on this instance`,
    );
  }
}

/** A failed local write's code, else its message: the code names no path. */
function errorText(error: unknown): string {
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? code : error instanceof Error ? error.message : String(error);
}

/** The same instance key (B-301), as assessStaleness matches a live record's host; false when either has none. */
function sameInstanceKey(a: string, b: string): boolean {
  try {
    return instanceKey(a) === instanceKey(b);
  } catch {
    return false;
  }
}
