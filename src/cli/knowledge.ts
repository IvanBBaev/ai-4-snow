// What the commands say of an instance's stored knowledge: its identity, age, class and domain.
// `kb` loads this module, so it imports no http, session or runner module but for types (test/import-boundary.test.js).
import { normalizeBaseUrl, type InstanceProfile } from "../config.js";
import { classFields } from "../flags/add.js";
import { profileNamesDomains } from "../flags/all-domains.js";
import { KnowledgeError } from "../errors.js";
import { bindIdentity, storeKey } from "../keys.js";
import type { IdentityOutput, KnowledgeReport } from "../output.js";
import { assessStaleness, liveRecord, readLive, staleAdvice, type InstanceIdentity, type LiveRecord, type Staleness } from "../knowledge/identity.js";
import { BUILD_ID, domainNamesKept, domainScopeOf, knowledgeDir, readIdentity, readTsv, type KnowledgeMeta, type Snapshot } from "../knowledge/store.js";
import { domainNames, domainRef, type DomainRef } from "../knowledge/domains.js";
import type { DomainScope } from "../knowledge/extract.js";
import type { DataClass, EnvironmentRole } from "../policy.js";
import { voidCapability } from "../knowledge/capabilities.js";
import type { LiveIdentity } from "../protocol.js";
import { classStateOf, write, type Context } from "./context.js";

export const identityOutput = ({ format: _format, ...identity }: InstanceIdentity): IdentityOutput => identity;

/** The B-305 fields of a build's meta as discover and kb status report them, with the domain scope (B-340). */
export function metaFields(meta: KnowledgeMeta): { buildId?: string; release?: string; domainSeparated?: boolean; domainScope: DomainScope } {
  return {
    ...(meta.buildId && BUILD_ID.test(meta.buildId) ? { buildId: meta.buildId } : {}),
    ...(meta.release ? { release: meta.release } : {}),
    ...(typeof meta.domainSeparated === "boolean" ? { domainSeparated: meta.domainSeparated } : {}),
    domainScope: domainScopeOf(meta),
  };
}

/** B-271: the class and role fields of `kb`'s tag line; fail closed for a name whose profile cannot be read. */
export function kbClass(ctx: Context, name: string): { dataClass: DataClass; role: EnvironmentRole; warnings: string[] } {
  try {
    const state = classStateOf(ctx, { name });
    return { ...classFields(state), warnings: state.warnings };
  } catch {
    return { dataClass: "confidential", role: "undeclared", warnings: [] };
  }
}

/**
 * B-340: a build's domain names are shown only when the build kept them and the profile's class
 * still allows them (a class raised by hand after the build shows sys_ids).
 */
export function domainNamesOf(ctx: Context, name: string, build: Snapshot | undefined): Map<string, string> {
  return domainNames(
    build ? readTsv(name, "domains", ctx.home, build) : [],
    domainNamesKept(name, ctx.home, build) && profileNamesDomains(name, ctx.deps.env, ctx.home, ctx.deps.now),
  );
}

/** B-611: the domain a domain-separated build was discovered in, named from its domains.tsv. */
export function sessionDomainField(ctx: Context, name: string, build: Snapshot, meta: KnowledgeMeta): { sessionDomain?: DomainRef } {
  if (meta.domainSeparated !== true || !meta.info.sessionDomain) return {};
  return { sessionDomain: domainRef(domainNamesOf(ctx, name, build), meta.info.sessionDomain) };
}

export const otherHost = (id: string, host: string, name: string, now: string): KnowledgeError =>
  new KnowledgeError(
    `knowledge build ${id} describes ${host}, but instance "${name}" now points at ${now}. Nothing was sent`,
    `ask the user whether to rebuild the knowledge: ai-4-snow discover -i ${name}`,
  );

/** B-312: a build's staleness against the last live marker (live.json, or `live` just read) and its age. */
export function staleness(
  ctx: Context,
  name: string,
  build: Snapshot,
  meta: KnowledgeMeta,
  live: LiveRecord | undefined = readLive(knowledgeDir(name, ctx.home)),
): Staleness {
  return assessStaleness({ meta, identity: readIdentity(name, ctx.home, build), live, now: ctx.deps.now() });
}

/** FIX-005: voids the `probe --capabilities` record that the run's live marker contradicts, with or without knowledge. Local only. */
export function voidStaleCapability(ctx: Context, profile: InstanceProfile, result: { build?: string; live?: LiveIdentity }): void {
  const host = new URL(profile.baseUrl).host;
  voidCapability(knowledgeDir(profile.name, ctx.home), liveRecord(host, ctx.deps.now(), result.build, result.live));
}

/**
 * B-025: binds the profile's instance key to its host and the instance_id its run reported, or
 * warns `stale=identity` when the key's stores belong to another instance (or another host behind
 * the same key); a full discover rebinds it and destroys the key's salt. The knowledge's own
 * handling is B-312's (and B-303's): its warning stands in for this one. Local only. Returns
 * whether the key's stores are the instance's own: only then does a run fingerprint its result.
 */
export function checkStoreIdentity(
  ctx: Context,
  profile: InstanceProfile,
  instanceId: string | undefined,
  output: { warnings?: string[]; kb?: { stale?: Staleness } },
  rebind = false,
  onStale?: () => void,
): boolean {
  const key = storeKey(profile);
  const seen = bindIdentity(ctx.home, key, { host: new URL(profile.baseUrl).host, instanceId, profile: profile.name, now: ctx.deps.now, rebind });
  const warnings = [...(seen.notes ?? [])];
  if (seen.stale) onStale?.();
  if (seen.rebound) warnings.push(`this full discover bound the stores of instance key "${key}" to the instance it read, under a new fingerprint key`);
  if (seen.stale && !(output.kb?.stale && output.kb.stale.reason === "identity"))
    warnings.push(`stale=identity: ${seen.stale.detail}; ${staleAdvice("identity", profile.name)}`);
  if (warnings.length) output.warnings = [...(output.warnings ?? []), ...warnings];
  return !seen.stale;
}

/** Knowledge is built only by an explicit `discover` (R-05); run and probe just report it missing. */
export function knowledgeReport(profile: InstanceProfile, meta: KnowledgeMeta | undefined): KnowledgeReport | undefined {
  if (meta) return undefined;
  return {
    status: "missing",
    hint: `Knowledge for ${profile.name} is missing. Ask the user whether to build it (about 2 minutes of read-only load): ai-4-snow discover -i ${profile.name}`,
  };
}

export function warnNoDiscover(ctx: Context): void {
  if (ctx.values["no-discover"]) {
    write(ctx.io.stderr, "ai-4-snow: warning: --no-discover is deprecated and has no effect; run and probe never build the knowledge\n");
  }
}

/** A stored host in the profile's normal form; a host without a dot is compared as stored (FIX-245): discover stores the full host. */
export function sameHost(stored: string): string {
  try {
    return new URL(normalizeBaseUrl(stored, { customDomain: true })).host;
  } catch {
    return stored;
  }
}
