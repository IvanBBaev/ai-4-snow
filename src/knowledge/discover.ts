// Builds (or rebuilds) an instance's knowledge base in one signed-in session, holding the
// instance lock so two discovers never build the same instance at once.

import type { InstanceProfile } from "../config.js";
import { acquireLock, LockBusyError, type Lock, type LockOptions } from "../lock.js";
import type { NetworkCause } from "../net-errors.js";
import { withExecutor, type FailureKind } from "../runner.js";
import type { FetchLike } from "../session.js";
import { DATASETS, extract, ExtractError, type DatasetSpec } from "./extract.js";
import { currentBuild, knowledgeDir, lockFile, writeKnowledge, type KnowledgeMeta, type WriteHooks } from "./store.js";

export type DiscoverResult =
  | { ok: true; dir: string; meta: KnowledgeMeta; warnings?: string[] }
  | {
      ok: false;
      failure: FailureKind | "extract" | "busy";
      message: string;
      cause?: NetworkCause;
      /** busy: when the discover holding the lock started. */
      startedAt?: string;
      warnings?: string[];
    };

const DISCOVER_TIMEOUT_MS = 30 * 60_000;

export interface DiscoverOptions {
  progress?: (line: string) => void;
  fetchImpl?: FetchLike;
  /** Config folder; defaults to configHome(). */
  home?: string;
  /** Dataset specs; tests shrink the page size. */
  datasets?: DatasetSpec[];
  /** Aborts the scan from outside (SIGINT/SIGTERM/SIGHUP). */
  signal?: AbortSignal;
  /** Lock clock and liveness check; tests inject them. */
  lock?: LockOptions;
  hooks?: WriteHooks;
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
  const { progress = () => undefined, fetchImpl, home, datasets = DATASETS, hooks, signal } = options;
  const started = Date.now();
  const outcome = await withExecutor(profile, { timeoutMs: DISCOVER_TIMEOUT_MS, ...(fetchImpl ? { fetchImpl } : {}), ...(signal ? { signal } : {}) }, async (executor) => {
    try {
      return { extracted: await extract(executor, progress, datasets) };
    } catch (error) {
      if (error instanceof ExtractError) return { error: error.message };
      throw error;
    }
  });
  if (!outcome.ok) return { ok: false, failure: outcome.failure, message: outcome.message, ...(outcome.cause ? { cause: outcome.cause } : {}) };
  if ("error" in outcome.value) return { ok: false, failure: "extract", message: outcome.value.error ?? "" };
  const host = new URL(profile.baseUrl).host;
  try {
    const meta = writeKnowledge(profile.name, host, outcome.value.extracted, Date.now() - started, home, hooks);
    return { ok: true, dir: currentBuild(profile.name, home)?.dir ?? knowledgeDir(profile.name, home), meta };
  } catch (error) {
    if (error instanceof ExtractError) return { ok: false, failure: "extract", message: error.message };
    throw error;
  }
}
