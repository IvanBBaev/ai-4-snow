// `discover --all-domains --reason "<why>"` (B-340; OD-31 Q4): which domains a discover reads on a
// domain-separated instance, and whether it keeps the domains' names. By default a discover reads
// with a plain query(), so it sees the session's domains and global, and keeps no domain names.
// `--all-domains` reads every domain with queryNoDomain(): a recorded opt-in (meta.json, the
// journal's started line, and `domains=all` in the trailer of every script it posts), which needs a
// reason and passes the data policy's `allDomains` cell (src/policy.ts) before anything is read or
// sent. The cell is refused on a protected profile, which no flag unlocks, and on a `confidential`
// one without an authorisation record that names the domains: until B-230 builds the record,
// every `confidential` profile, so the cell is read with the record `missing`. Domain names are kept
// only where the `domainNames` cell is on (`synthetic` and `internal`); elsewhere every view shows
// the domain's sys_id. Both cells read the declared class without live signals: B-271 wires the
// class in force and B-341 the domain-separation property.

import { loadProfileFlags, type InstanceProfile } from "../config.js";
import { CliError, UsageError } from "../errors.js";
import type { DomainReading } from "../knowledge/extract.js";
import { dataPolicy } from "../policy.js";
import { sanitiseReason } from "../protocol.js";

/** What the agent does after a refusal: no confirmation in chat unlocks it. */
const NEXT = "drop --all-domains: a plain discover reads the session's domains; no flag unlocks every domain here";

/** The discover's domain reading, and the opt-in's reason when it reads every domain. */
export interface DomainChoice {
  reading: DomainReading;
  /** `--all-domains`: the reason, flattened as the trailer and the journal keep it. */
  reason?: string;
}

/**
 * The domain reading of a discover from its flags and its profile. Throws a UsageError for
 * `--all-domains` without a reason, and the policy's refusal (exit 3, `needsUserConfirmation:
 * false`) when the class or the protection does not allow it; both before anything is read or sent.
 */
export function domainChoice(
  values: { "all-domains"?: boolean | undefined; reason?: string | undefined },
  profile: Pick<InstanceProfile, "name" | "protected" | "dataClass">,
): DomainChoice {
  const policy = dataPolicy({ profile: profile.name, dataClass: profile.dataClass, protected: profile.protected, role: "undeclared", record: "missing" });
  const names = policy.domainNames.on;
  if (!values["all-domains"]) return { reading: { scope: "session", names } };
  const reason = sanitiseReason(values.reason ?? "");
  if (!reason) throw new UsageError('discover --all-domains reads every domain and needs --reason "<why every domain is needed>"');
  const cell = policy.allDomains;
  if (!cell.on) {
    const { failure, exit, needsUserConfirmation, message } = cell.refusal;
    throw new CliError(message, exit, failure, undefined, { instance: profile.name, needsUserConfirmation, ran: "no", next: NEXT });
  }
  return { reading: { scope: "all", names }, reason };
}

/**
 * Whether the profile's class allows domain names (the policy's `domainNames` cell), for the CLI's
 * `sessionDomain` and a run's `domain`: a class raised by hand after a build shows sys_ids. False
 * when the profile cannot be read.
 */
export function profileNamesDomains(name: string, env: Parameters<typeof loadProfileFlags>[1]): boolean {
  try {
    const flags = loadProfileFlags(name, env);
    return domainChoice({}, { name, protected: flags.protected, dataClass: flags.dataClass }).reading.names;
  } catch {
    return false;
  }
}
