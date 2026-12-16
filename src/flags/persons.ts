// Which class masks what identifies a person in the knowledge and the journal (B-292): the class in force, read when it is
// needed. A profile that cannot be read counts as `confidential`, as everywhere a class is asked.

import { classState, reportedFloors, unheldFloors } from "../class-record.js";
import type { Env } from "../config.js";
import type { InstanceInfo } from "../knowledge/extract.js";
import type { KnowledgeMeta } from "../knowledge/store.js";
import { classOf } from "./add.js";

/** Whether the profile's class masks them now. */
export function profileMasksPersons(name: string, env: Env, dataDir: string, now: () => number): boolean {
  try {
    return classOf(name, env, dataDir, now).policy.maskPersonLiterals;
  } catch {
    return true;
  }
}

/** A discover's profile, and the class it started with. */
export interface DiscoverClass {
  name: string;
  host: string;
  env: Env;
  dataDir: string;
  now: () => number;
  atStart: Pick<ReturnType<typeof classState>, "policy" | "record">;
}

/**
 * Whether a discover masks them, asked after the instance said who it is and again before the build is written: the strictest of the
 * class at the start, what the instance reported (recorded or not) and the class now, as for a run's document (B-959).
 */
export function discoverMasksPersons(
  { name, host, env, dataDir, now, atStart }: DiscoverClass,
  live: Pick<InstanceInfo, "instanceName" | "instanceId">,
): boolean {
  if (atStart.policy.maskPersonLiterals || profileMasksPersons(name, env, dataDir, now)) return true;
  const { instanceName, instanceId } = live;
  const reported = { instanceName, instanceId };
  const marks = atStart.record?.marks;
  return unheldFloors(dataDir, name, host, reported, marks).length > 0 || reportedFloors(atStart.record, marks, host, reported).length > 0;
}

/** What `kb` says of a build kept without the mask, on a profile whose class is `confidential` now. */
export const personsWarning = (name: string): string =>
  `the conditions of the knowledge of "${name}" were stored without masking what identifies a person, and its class is confidential: kb masks the literals of them that may as it shows them, ` +
  `but its files may still hold such a literal; rebuild it: ai-4-snow discover -i ${name}`;

/** True for a build whose conditions `kb` masks as it shows them. */
export const unmaskedPersons = (meta: Pick<KnowledgeMeta, "maskedPersons">): boolean => meta.maskedPersons !== true;
