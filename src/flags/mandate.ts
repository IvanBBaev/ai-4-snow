// The CLI's side of the authorisation record (B-230; OD-31 Q5, OD-58 I4-Q28): the refusal of a command that reaches the
// instance, before its first request and before the journal says that it started, and the warning of a run without a
// valid record. What the record allows is the policy's (src/policy.ts), its form src/mandate.ts.

import type { CliError } from "../errors.js";
import type { HistoryCommand } from "../history.js";
import type { DataPolicy } from "../policy.js";
import { policyRefusal } from "./add.js";

/** What the agent does after a `mandate` refusal: only a person changes the record, and no flag stands in for it. */
export function mandateNext({ authorisation }: Pick<DataPolicy, "authorisation">): string {
  if (authorisation.state === "expired")
    return "tell the user that the authorisation ended: a person renews the record in the profile, or deletes what this machine keeps of the instance (forget is not available yet, B-298); nothing was deleted, and no flag unlocks it";
  return 'tell the user: a person writes the authorisation record into the profile (README: "The authorisation record"), or confirms the class and role at a terminal (ai-4-snow class) when the instance holds no such data or was cloned; no flag unlocks it';
}

/** Level (a): the refusal of a command that reaches the instance, or undefined when the record, or the class, allows it. */
export function mandateRefusal(policy: DataPolicy, name: string, command: HistoryCommand): CliError | undefined {
  const cell = command === "discover" ? policy.discover : policy.network;
  return cell.on ? undefined : policyRefusal(cell.refusal, name, mandateNext(policy));
}

/** The warning of a run on `confidential` without a valid record: the last of the policy's, after one per floor. */
export function recordWarnings(policy: DataPolicy): string[] {
  return policy.warnings.slice(policy.raisedBy.length);
}
