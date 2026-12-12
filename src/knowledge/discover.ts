// Builds (or rebuilds) an instance's knowledge base in one signed-in session, holding the
// instance lock so two discovers never build the same instance at once.

import type { InstanceProfile } from "../config.js";
import { acquireLock, LockBusyError, type Lock, type LockOptions } from "../lock.js";
import type { NetworkCause } from "../net-errors.js";
import { failureDetail, withExecutor, type FailureDetail, type FailureKind } from "../runner.js";
import type { FetchLike } from "../session.js";
import { DATASETS, extract, ExtractError, type DatasetSpec } from "./extract.js";
import type { InstanceIdentity } from "./identity.js";
import { currentBuild, knowledgeDir, lockFile, readIdentity, writeKnowledge, type KnowledgeMeta, type WriteHooks } from "./store.js";

export type DiscoverResult =
  | { ok: true; dir: string; meta: KnowledgeMeta; identity?: InstanceIdentity; warnings?: string[] }
  | {
      ok: false;
      failure: FailureKind | "extract" | "busy";
      message: string;
      cause?: NetworkCause;
      /** busy: when the discover holding the lock started. */
      startedAt?: string;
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
  const { progress = () => undefined, fetchImpl, home, datasets = DATASETS, hooks, signal, retryAuth, now } = options;
  const started = Date.now();
  const session = {
    timeoutMs: DISCOVER_TIMEOUT_MS,
    ...(fetchImpl ? { fetchImpl } : {}),
    ...(signal ? { signal } : {}),
    ...(home ? { home } : {}),
    ...(retryAuth ? { retryAuth } : {}),
    ...(now ? { now } : {}),
  };
  const outcome = await withExecutor(profile, session, async (executor) => {
    try {
      return { extracted: await extract(executor, progress, datasets) };
    } catch (error) {
      if (error instanceof ExtractError) return { error: error.message };
      throw error;
    }
  });
  if (!outcome.ok) return { ok: false, failure: outcome.failure, message: outcome.message, ...failureDetail(outcome), ...(outcome.cause ? { cause: outcome.cause } : {}) };
  if ("error" in outcome.value) return { ok: false, failure: "extract", message: outcome.value.error ?? "" };
  const host = new URL(profile.baseUrl).host;
  try {
    const meta = writeKnowledge(profile.name, host, outcome.value.extracted, Date.now() - started, home, hooks);
    const build = currentBuild(profile.name, home);
    const identity = readIdentity(profile.name, home, build);
    return { ok: true, dir: build?.dir ?? knowledgeDir(profile.name, home), meta, ...(identity ? { identity } : {}) };
  } catch (error) {
    if (error instanceof ExtractError) return { ok: false, failure: "extract", message: error.message };
    throw error;
  }
}
