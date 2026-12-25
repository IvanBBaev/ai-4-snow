import type { InstanceProfile } from "../config.js";
import { observeRun } from "../flags/add.js";
import { domainChoice, type DomainChoice } from "../flags/all-domains.js";
import { discoverHooks } from "../flags/timeout.js";
import { historyWrite, writeAhead } from "../flags/write-ahead.js";
import { CliError, EXIT } from "../errors.js";
import { HISTORY_VERSION, newRunId } from "../history.js";
import type { DiscoverOutput, IdentityOutput } from "../output.js";
import { discover, type PagesResult, type RefreshResult } from "../knowledge/discover.js";
import type { NetworkCause } from "../net-errors.js";
import { kbFullEveryDays, kbMaxAgeWarning } from "../knowledge/identity.js";
import type { DomainRef } from "../knowledge/domains.js";
import type { DomainScope } from "../knowledge/extract.js";
import { failureDetail, type FailureDetail, type Ran } from "../runner.js";
import type { Attribution, Precondition } from "../protocol.js";
import { markUntrusted } from "../untrusted.js";
import { classStateOf, print, write, type Context, type Handler } from "../cli/context.js";
import { afterRun, guardAndRecord, keepProduction, outcome, refreshProduction, rememberClass, startedLine } from "../cli/journal.js";
import {
  addClassWarnings,
  attributionOf,
  authBackoff,
  journalPolicyRefusal,
  refuseInsecureTransport,
  refuseMandate,
  requireReason,
  requireTicket,
  selectInstance,
  ticketOf,
  waivedTarget,
} from "../cli/target.js";
import { checkStoreIdentity, identityOutput, metaFields, sessionDomainField } from "../cli/knowledge.js";

interface KnowledgeBuild extends FailureDetail {
  ok: boolean;
  failure?: string;
  message?: string;
  precondition?: Precondition;
  needsUserConfirmation?: false;
  stopRetrying?: true;
  ran?: Ran;
  cause?: NetworkCause;
  startedAt?: string;
  resumable?: true;
  resumedAt?: { dataset: string; page: number };
  refresh?: RefreshResult;
  pages?: PagesResult;
  published?: boolean;
  unchanged?: true;
  dir?: string;
  discoveredAt?: string;
  build?: string;
  buildId?: string;
  release?: string;
  domainSeparated?: boolean;
  domainScope?: DomainScope;
  sessionDomain?: DomainRef;
  durationMs?: number;
  counts?: Record<string, number>;
  identity?: IdentityOutput;
  warnings?: string[];
}

/** Builds the knowledge; `ran`, for the journal: of a failure that gives none, "no" only where no script was sent (FIX-297). */
async function buildKnowledge(
  ctx: Context,
  profile: InstanceProfile,
  attribution: Attribution,
  domains: DomainChoice,
): Promise<{ result: KnowledgeBuild; ran: Ran }> {
  const { stderr } = ctx.io;
  const postHooks = discoverHooks({ command: "discover", id: attribution.id, writeMode: false, stderr });
  ctx.progress(`building knowledge for "${profile.name}"…`);
  const result = await discover(profile, {
    progress: ctx.progress,
    fetchImpl: ctx.deps.fetchImpl,
    attribution,
    domains: domains.reading,
    ...(domains.reason ? { domainsReason: domains.reason } : {}),
    ...(postHooks ? { postHooks } : {}),
    ...(ctx.deps.signal ? { signal: ctx.deps.signal } : {}),
    ...(ctx.values.resume ? { resume: true } : {}),
    ...(ctx.values.incremental ? { incremental: true, fullEveryDays: kbFullEveryDays(ctx.deps.env) } : {}),
    ...authBackoff(ctx),
  });
  const renamed = ctx.values.incremental ? kbMaxAgeWarning(ctx.deps.env) : undefined;
  if (renamed) result.warnings = [renamed, ...(result.warnings ?? [])];
  for (const warning of result.warnings ?? []) write(stderr, `ai-4-snow: warning: ${warning}\n`);
  if (!result.ok && result.precondition?.kind === "production") keepProduction(ctx, profile, result, result.live, result.refusedAt);
  if (!result.ok) {
    const failed: KnowledgeBuild = {
      ok: false,
      failure: result.failure,
      message: result.message,
      ...failureDetail(result),
      ...(result.precondition ? { precondition: result.precondition } : {}),
      // As a run's refusal: the same command is refused again, and no confirmation of the user changes that.
      ...(result.refusedAt !== undefined ? { needsUserConfirmation: false as const, stopRetrying: true as const } : {}),
      ...(result.ran ? { ran: result.ran } : {}),
      ...(result.cause ? { cause: result.cause } : {}),
      ...(result.startedAt ? { startedAt: result.startedAt } : {}),
      ...(result.resumable ? { resumable: true } : {}),
      ...(result.warnings?.length ? { warnings: result.warnings } : {}),
    };
    return { result: failed, ran: result.ran ?? (result.sent ? "unknown" : "no") };
  }
  const { meta, identity } = result;
  // B-025: a discover binds the instance key's stores to the instance it read; a full one rebinds them.
  const bound: { warnings?: string[] } = {};
  afterRun(ctx, bound, "identity record not written", () => checkStoreIdentity(ctx, profile, meta.info.instanceId, bound, result.refresh.mode === "full"));
  // B-271: rebinding the stores confirms no class: another identity than the confirmed one raises it, as after a run.
  afterRun(ctx, bound, "class record not written", () => {
    const { instanceName, instanceId } = meta.info;
    const raised = observeRun(profile.name, meta.host, { instanceName, instanceId }, ctx.deps.env, { dataDir: ctx.home, now: ctx.deps.now });
    if (raised.length) bound.warnings = [...(bound.warnings ?? []), ...raised];
  });
  let sessionDomain: ReturnType<typeof sessionDomainField> = {};
  afterRun(ctx, bound, "session domain not named", () => {
    sessionDomain = sessionDomainField(ctx, profile.name, { id: meta.buildId, dir: result.dir }, meta);
  });
  const built: KnowledgeBuild = {
    ok: true,
    published: result.published,
    ...(result.published ? {} : { unchanged: true as const }),
    dir: result.dir,
    discoveredAt: meta.discoveredAt,
    build: meta.info.build,
    ...metaFields(meta),
    ...sessionDomain,
    durationMs: meta.durationMs,
    counts: meta.counts,
    ...(identity ? { identity: identityOutput(identity) } : {}),
    ...(result.resumedAt ? { resumedAt: result.resumedAt } : {}),
    refresh: result.refresh,
    ...(result.pages ? { pages: result.pages } : {}),
    warnings: [...(result.warnings ?? []), ...meta.warnings, ...(bound.warnings ?? [])],
  };
  return { result: built, ran: "yes" };
}

/**
 * B-340: the discover's domain reading (src/flags/all-domains.ts). A refusal of `--all-domains`
 * (exit 3) is journaled as a `blocked` line, as the protected refusals are, then thrown.
 */
function discoverDomains(ctx: Context, profile: InstanceProfile): DomainChoice {
  try {
    return domainChoice(ctx.values, profile.name, classStateOf(ctx, profile).policy);
  } catch (error) {
    if (error instanceof CliError && error.exit === EXIT.notSent) journalPolicyRefusal(ctx, profile, "discover", error, { allDomains: true });
    throw error;
  }
}

export const handler: Handler = async (ctx) => {
  requireReason(ctx);
  const profile = selectInstance(ctx);
  // B-340: the domain scope and its refusals come before every other gate; no flag unlocks them.
  const domains = discoverDomains(ctx, profile);
  refuseMandate(ctx, profile, "discover");
  refuseInsecureTransport(ctx, profile);
  requireTicket(ctx, profile);
  const flags = { allowProtected: Boolean(ctx.values["allow-protected"]), ...(domains.reading.scope === "all" ? { allDomains: true } : {}) };
  guardAndRecord(ctx, profile, "discover", "the read-only metadata scan may run on", flags, true);
  const id = newRunId();
  const started = Date.now();
  const shown = waivedTarget(ctx, profile, ticketOf(ctx, profile).waiver);
  // Write-ahead; on a protected instance it must succeed before anything is sent (B-227).
  const ahead = writeAhead(ctx, profile, () => startedLine(ctx, profile, "discover", id, flags));
  if (ahead.failure) {
    const refused: DiscoverOutput = {
      v: 1,
      command: "discover",
      ok: false,
      failure: "io",
      message: ahead.failure.message,
      io: ahead.failure.io,
      instance: profile.name,
      ...shown,
      host: new URL(profile.baseUrl).host,
    };
    print(ctx, refused);
    return outcome(ctx, refused);
  }
  // discover() adds domains=all to the trailers of a discover that reads every domain (B-340).
  rememberClass(ctx, profile);
  const { result, ran } = await buildKnowledge(ctx, profile, attributionOf(ctx, profile, "discover", id), domains);
  historyWrite(ctx, profile, () => ({
    v: HISTORY_VERSION,
    kind: "finished",
    id,
    at: new Date(ctx.deps.now()).toISOString(),
    outcome: { ok: result.ok, ...(result.failure ? { failure: result.failure } : {}), ran },
    durationMs: Date.now() - started,
  }));
  const discovered: DiscoverOutput = { v: 1, command: "discover", instance: profile.name, ...result, ...shown, host: new URL(profile.baseUrl).host };
  refreshProduction(ctx, profile, discovered, result.precondition?.kind === "production" ? "true" : undefined);
  addClassWarnings(ctx, discovered);
  print(ctx, markUntrusted(discovered, ["excerpt", "precondition"]));
  return outcome(ctx, result);
};
