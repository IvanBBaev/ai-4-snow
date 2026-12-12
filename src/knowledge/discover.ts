// Builds (or rebuilds) an instance's knowledge base in one signed-in session, holding the
// instance lock so two discovers never build the same instance at once. Pages stream to the
// staging folder with a checkpoint after each one (staging.ts): an interrupted discover can
// be continued with `resume`, as long as the instance build and the dataset specs are the same.

import type { InstanceProfile } from "../config.js";
import { acquireLock, LockBusyError, type Lock, type LockOptions } from "../lock.js";
import type { NetworkCause } from "../net-errors.js";
import { failureDetail, withExecutor, type FailureDetail, type FailureKind, type ScriptExecutor, type SessionOutcome } from "../runner.js";
import type { FetchLike } from "../session.js";
import { DATASETS, datasetsFor, extractInto, ExtractError, instanceInfo, type DatasetSpec } from "./extract.js";
import type { InstanceIdentity } from "./identity.js";
import { hasCheckpoint, Staging, type ResumePoint } from "./staging.js";
import { currentBuild, knowledgeDir, lockFile, readIdentity, writeKnowledgeFrom, type KnowledgeMeta, type WriteHooks } from "./store.js";

export type DiscoverResult =
  | {
      ok: true;
      dir: string;
      meta: KnowledgeMeta;
      identity?: InstanceIdentity;
      /** Set when the run continued an interrupted discover: where it picked up. */
      resumedAt?: ResumePoint;
      warnings?: string[];
    }
  | {
      ok: false;
      failure: FailureKind | "extract" | "busy";
      message: string;
      cause?: NetworkCause;
      /** busy: when the discover holding the lock started. */
      startedAt?: string;
      /** The pages stored so far are kept: `discover --resume` continues from the last one. */
      resumable?: boolean;
      warnings?: string[];
    } & FailureDetail;

const DISCOVER_TIMEOUT_MS = 30 * 60_000;

export interface DiscoverOptions {
  progress?: (line: string) => void;
  fetchImpl?: FetchLike;
  /** Data folder; defaults to dataHome(). */
  home?: string;
  /** Dataset specs; tests shrink the page size. */
  datasets?: DatasetSpec[];
  /** Aborts the scan from outside (SIGINT/SIGTERM/SIGHUP). */
  signal?: AbortSignal;
  /** Lock clock and liveness check; tests inject them. */
  lock?: LockOptions;
  hooks?: WriteHooks;
  /** Sign in even within the auth backoff window. */
  retryAuth?: boolean;
  /** Clock of the auth backoff (default Date.now). */
  now?: () => number;
  /** Continue an interrupted discover from its checkpoint (same host, build and specs). */
  resume?: boolean;
  /** Opens the signed-in session (default withExecutor); tests hand in a fake executor. */
  session?: <T>(work: (executor: ScriptExecutor) => Promise<T>) => Promise<SessionOutcome<T>>;
}

export async function discover(profile: InstanceProfile, options: DiscoverOptions = {}): Promise<DiscoverResult> {
  const { home } = options;
  let lock: Lock;
  try {
    lock = acquireLock(lockFile(profile.name, home), options.lock);
  } catch (error) {
    if (!(error instanceof LockBusyError)) throw error;
    const { startedAt } = error.holder;
    return {
      ok: false,
      failure: "busy",
      message: `another discover of "${profile.name}" has been running since ${startedAt} (process ${error.holder.pid}); nothing was sent. Wait for it to finish, then check: ai-4-snow kb status -i ${profile.name}`,
      startedAt,
    };
  }
  const warnings = lock.tookOver
    ? [`took over a stale lock of a discover started ${lock.tookOver.startedAt} (process ${lock.tookOver.pid} on ${lock.tookOver.host})`]
    : [];
  try {
    const result = await discoverLocked(profile, options);
    return warnings.length ? { ...result, warnings: [...warnings, ...(result.warnings ?? [])] } : result;
  } finally {
    lock.release();
  }
}

async function discoverLocked(profile: InstanceProfile, options: DiscoverOptions): Promise<DiscoverResult> {
  const { progress = () => undefined, fetchImpl, home, datasets = DATASETS, hooks, signal, retryAuth, now, resume } = options;
  const started = Date.now();
  const root = knowledgeDir(profile.name, home);
  const host = new URL(profile.baseUrl).host;
  const session = {
    timeoutMs: DISCOVER_TIMEOUT_MS,
    ...(fetchImpl ? { fetchImpl } : {}),
    ...(signal ? { signal } : {}),
    ...(home ? { home } : {}),
    ...(retryAuth ? { retryAuth } : {}),
    ...(now ? { now } : {}),
  };
  const notes: string[] = [];
  const open = options.session ?? (<T>(work: (executor: ScriptExecutor) => Promise<T>) => withExecutor(profile, session, work));
  const outcome = await open(async (executor) => {
    try {
      const info = await instanceInfo(executor);
      // A domain-separated instance reads every domain and the domain columns (B-611).
      const specs = datasetsFor(info, datasets);
      const opened = Staging.open(root, { host, info, datasets: specs, resume: Boolean(resume) });
      if (opened.notice) notes.push(opened.notice);
      if (opened.resumed) progress(`resuming at ${opened.resumed.dataset} page ${opened.resumed.page}`);
      const warnings = await extractInto(executor, opened.staging, progress, specs);
      return { info, staging: opened.staging, resumedAt: opened.resumed, warnings };
    } catch (error) {
      if (error instanceof ExtractError) return { error: error.message };
      throw error;
    }
  });
  const withNotes = (result: DiscoverResult): DiscoverResult => (notes.length ? { ...result, warnings: [...notes, ...(result.warnings ?? [])] } : result);
  const failed = (result: Extract<DiscoverResult, { ok: false }>): DiscoverResult => {
    if (!hasCheckpoint(root)) return withNotes(result);
    return withNotes({ ...result, resumable: true, ...(result.hint ? {} : { hint: `ai-4-snow discover -i ${profile.name} --resume` }) });
  };
  if (!outcome.ok) return failed({ ok: false, failure: outcome.failure, message: outcome.message, ...failureDetail(outcome), ...(outcome.cause ? { cause: outcome.cause } : {}) });
  if ("error" in outcome.value) return failed({ ok: false, failure: "extract", message: outcome.value.error ?? "" });
  const { info, staging, resumedAt, warnings } = outcome.value;
  try {
    const meta = writeKnowledgeFrom(profile.name, host, { info, warnings, rows: (file) => staging.rows(file) }, Date.now() - started, home, {
      ...hooks,
      notice: (message) => {
        notes.push(message);
        hooks?.notice?.(message);
      },
    });
    staging.remove();
    const build = currentBuild(profile.name, home);
    const identity = readIdentity(profile.name, home, build);
    return withNotes({ ok: true, dir: build?.dir ?? knowledgeDir(profile.name, home), meta, ...(identity ? { identity } : {}), ...(resumedAt ? { resumedAt } : {}) });
  } catch (error) {
    if (!(error instanceof ExtractError)) throw error;
    // Implausible knowledge: resuming the complete extraction would only rebuild it.
    staging.remove();
    return withNotes({ ok: false, failure: "extract", message: error.message });
  }
}
