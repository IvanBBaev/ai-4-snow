// The refusal of `run --raw` where the instance is not known to be a non-production one (FIX-139; OD-54, I4-Q14).
// A raw script has no wrapper, so nothing reads glide.installation.production before its first line. The last
// wrapped run's reading, which live.json keeps per instance, stands in for it: `false` lets a raw run go, and
// `true`, a run that could not tell, a record without the value and no record at all refuse it, with no request.

import { CliError, EXIT } from "./errors.js";
import { liveFor, type LiveRecord } from "./knowledge/identity.js";
import { PRODUCTION_PROPERTY } from "./prelude/production.js";

const MESSAGES = {
  production: `The last run on this instance read ${PRODUCTION_PROPERTY} as true, and --raw sends the script without the wrapper's production check. No flag unlocks this. Nothing was sent; tell the user. The CLI never sets this property: the person sets it to false in the instance UI.`,
  "production-unknown": `--raw sends the script without the wrapper's production check, so it runs only where the last wrapped run on this instance read ${PRODUCTION_PROPERTY} as false, and none did (no run yet, or its answer was missing or unreadable). Nothing was sent: run a script without --raw first, which reads the property, or tell the user.`,
} as const;

/** The refusal of a `--raw` run against `host` given live.json's record, or undefined when the last wrapped run read `false`. */
export function rawProductionRefusal(live: LiveRecord | undefined, host: string, instance: string): CliError | undefined {
  const production = liveFor(live, host)?.production;
  if (production === "false") return undefined;
  const kind = production === "true" ? "production" : "production-unknown";
  return new CliError(`Not sent: ${MESSAGES[kind]}`, EXIT.notSent, "precondition", undefined, {
    instance,
    ran: "no",
    returned: false,
    logs: [],
    durationMs: 0,
    needsUserConfirmation: false,
    stopRetrying: true,
    precondition: { kind, message: MESSAGES[kind] },
  });
}
