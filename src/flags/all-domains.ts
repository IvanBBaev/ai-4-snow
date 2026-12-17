// `discover --all-domains --reason "<why>"` (B-340; OD-31 Q4): which domains a discover reads on a
// domain-separated instance, and whether it keeps the domains' names. By default a discover reads
// with a plain query(), so it sees the session's domains and global, and keeps no domain names.
// `--all-domains` reads every domain with queryNoDomain(): a recorded opt-in (meta.json, the
// journal's started line, and `domains=all` in the trailer of every script it posts), which needs a
// reason and passes the data policy's `allDomains` cell (src/policy.ts) before anything is read or
// sent. The cell is refused on a protected profile, which no flag unlocks, and on a `confidential`
// one without a valid authorisation record that names domains (`domains=`, B-230); the CLI does not
// compare the domains it then reads with the named ones. Domain names are kept
// only where the `domainNames` cell is on (`synthetic` and `internal`); elsewhere every view shows
// the domain's sys_id. Both cells read the class in force (B-271); B-341 adds the domain-separation
// property.

import type { Env } from "../config.js";
import { UsageError } from "../errors.js";
import type { DomainReading } from "../knowledge/extract.js";
import type { DataPolicy } from "../policy.js";
import { hasReasonText, sanitiseReason } from "../protocol.js";
import { classOf, policyRefusal } from "./add.js";
import { mandateNext } from "./mandate.js";

/** What the agent does after a refusal where a plain discover is allowed: no confirmation in chat unlocks it. */
const NEXT = "drop --all-domains: a plain discover reads the session's domains; no flag unlocks every domain here";

/** The discover's domain reading, and the opt-in's reason when it reads every domain. */
export interface DomainChoice {
  reading: DomainReading;
  /** `--all-domains`: the reason, flattened as the trailer and the journal keep it. */
  reason?: string;
}

/**
 * The domain reading of a discover from its flags and its profile's policy. Throws a UsageError for
 * `--all-domains` without a reason that holds a letter or a digit once cleaned (FIX-104's rule,
 * FIX-193: blank glyphs, marks, punctuation or symbols alone are none), and the policy's refusal
 * (exit 3, `needsUserConfirmation: false`) when the class or the protection does not allow it; both
 * before anything is read or sent.
 */
export function domainChoice(
  values: { "all-domains"?: boolean | undefined; reason?: string | undefined },
  name: string,
  policy: Pick<DataPolicy, "domainNames" | "allDomains" | "discover" | "authorisation">,
): DomainChoice {
  const names = policy.domainNames.on;
  if (!values["all-domains"]) return { reading: { scope: "session", names } };
  if (!hasReasonText(values.reason)) throw new UsageError('discover --all-domains reads every domain and needs --reason "<why every domain is needed>"');
  const reason = sanitiseReason(values.reason ?? "");
  const cell = policy.allDomains;
  if (!cell.on) throw policyRefusal(cell.refusal, name, policy.discover.on ? NEXT : `drop --all-domains, and ${mandateNext(policy)}`);
  return { reading: { scope: "all", names }, reason };
}

/**
 * Whether the profile's class allows domain names (the policy's `domainNames` cell), for the CLI's
 * `sessionDomain` and a run's `domain`: a class raised after a build shows sys_ids. False
 * when the profile cannot be read.
 */
export function profileNamesDomains(name: string, env: Env, dataDir: string, now: () => number): boolean {
  try {
    return classOf(name, env, dataDir, now).policy.domainNames.on;
  } catch {
    return false;
  }
}
