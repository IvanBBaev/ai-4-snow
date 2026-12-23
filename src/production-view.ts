// What a profile's instance says of being production, as `instances`, `doctor` and every `target` show it, and the
// warning of a write while the instance may send e-mail (B-268's steps 6 and 7; FIX-158). Reads only.

import { readClassRecord } from "./class-record.js";
import { liveFor, readLive } from "./knowledge/identity.js";
import { knowledgeDir } from "./knowledge/store.js";
import type { DataClass, EnvironmentRole } from "./policy.js";

/** `glide.installation.production` as last read; "unknown" when no read could tell. */
export type ProductionView = "true" | "false" | "unknown";

const SMTP_PROPERTY = "glide.email.smtp.active";

/**
 * `true` when the last read of the host's flag, the class record or `observed` (this run's own read) says so: the class
 * record keeps it over a later `false` until a person has confirmed it, and the class in force follows that record.
 * `false` only when the last read was `false` and no record contradicts it: a class record that cannot be read may.
 */
export function productionView(dataDir: string, profile: string, host: string, observed?: ProductionView): ProductionView {
  const last = host ? liveFor(readLive(knowledgeDir(profile, dataDir)), host)?.production : undefined;
  const read = readClassRecord(dataDir, profile);
  const recorded = read.state === "ok" && (read.record.production !== undefined || read.record.confirmedProduction === true);
  if (observed === "true" || last === "true" || recorded) return "true";
  if (read.state === "bad") return "unknown";
  return observed ?? last ?? "unknown";
}

/** The roles whose data may be real and whose profile may allow writes; `undeclared` is one of them for all the CLI knows. */
const WARNED_ROLES: readonly EnvironmentRole[] = ["dev", "test", "clone", "undeclared"];

/** The warning of a write that ran, or may have, on a `confidential` instance that sends e-mail or did not say; never a refusal. */
export function smtpWriteWarning(inForce: { dataClass: DataClass; role: EnvironmentRole }, smtp: "true" | "false" | undefined): string | undefined {
  if (inForce.dataClass !== "confidential" || !WARNED_ROLES.includes(inForce.role) || smtp === "false") return undefined;
  const state =
    smtp === "true"
      ? `outbound e-mail is on (${SMTP_PROPERTY} is true) on this confidential instance`
      : `this run did not learn whether outbound e-mail is on (${SMTP_PROPERTY}) on this confidential instance`;
  return `${state}: a write may send e-mail to real people. Tell the user before the next write; a person turns outbound e-mail off in the instance's UI`;
}
