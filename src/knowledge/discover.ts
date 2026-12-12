// Builds (or rebuilds) an instance's knowledge base in one signed-in session.

import type { InstanceProfile } from "../config.js";
import type { NetworkCause } from "../net-errors.js";
import { withExecutor, type FailureKind } from "../runner.js";
import type { FetchLike } from "../session.js";
import { DATASETS, extract, ExtractError, type DatasetSpec } from "./extract.js";
import { knowledgeDir, writeKnowledge, type KnowledgeMeta } from "./store.js";

export type DiscoverResult =
  | { ok: true; dir: string; meta: KnowledgeMeta }
  | { ok: false; failure: FailureKind | "extract"; message: string; cause?: NetworkCause };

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
}

export async function discover(profile: InstanceProfile, options: DiscoverOptions = {}): Promise<DiscoverResult> {
  const { progress = () => undefined, fetchImpl, home, datasets = DATASETS, signal } = options;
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
    const meta = writeKnowledge(profile.name, host, outcome.value.extracted, Date.now() - started, home);
    return { ok: true, dir: knowledgeDir(profile.name, home), meta };
  } catch (error) {
    if (error instanceof ExtractError) return { ok: false, failure: "extract", message: error.message };
    throw error;
  }
}
