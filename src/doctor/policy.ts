// doctor's policy check, one per profile: the instance policy as a run last read it.

import type { ProfileWrites } from "../config.js";
import { liveFor, readLive } from "../knowledge/identity.js";
import { knowledgeDir } from "../knowledge/store.js";
import { ok, warn, type DoctorCheck } from "./check.js";

/**
 * The instance policy as a wrapped run last read it (B-966), from live.json: doctor reads nothing of the instance. A run
 * reports how many keys the policy lists, never which: whether it lists the local key is known when a well-formed one
 * lists none, or when a story POST has asked with that key since the policy's text last changed.
 */
export function policyCheck(name: string, host: string | undefined, writes: ProfileWrites | undefined, keyFp: string | undefined, home: string): DoctorCheck {
  const at = { instance: name };
  const record = host === undefined ? undefined : liveFor(readLive(knowledgeDir(name, home)), host)?.policy;
  if (!record) return ok("policy", "no run has recorded the instance policy (ai4snow.policy) yet: the next one does", at);
  const { key, ...seen } = record;
  const listed = keyFp === undefined ? undefined : seen.keys === 0 && seen.mode === null ? false : key?.keyFp === keyFp ? key.listed : undefined;
  const found = { ...at, policy: { ...seen, ...(listed === undefined ? {} : { keyListed: listed }) } };
  const local =
    keyFp === undefined
      ? "there is no local approval key"
      : listed === undefined
        ? "whether it lists the local approval key is not known: only the answer to a story step tells"
        : `the local approval key ${keyFp} is ${listed ? "" : "not "}listed`;
  const says = seen.present
    ? `mode ${seen.mode ?? "none"}, writes ${seen.writes ?? "not limited"}, ${seen.keys} key(s)`
    : "there is no ai4snow.policy, or it is empty";
  const problems = [
    ...(seen.mode === "off" ? ["it stops every wrapped script (off, no-copy, or a text that could not be read)"] : []),
    ...(seen.mode === "read-only" ? ["it counts as read-only: it is malformed or uses what this version does not support"] : []),
    ...(writes === "story-only" && seen.writes !== "story-only" ? ["the profile says SN_WRITES=story-only and the policy does not"] : []),
    ...(writes === "story-only" && listed === false ? ["a story needs the local key in keys="] : []),
  ];
  const detail = [`the instance policy read at ${seen.at}: ${says}`, local, ...problems].join("; ");
  return problems.length
    ? warn("policy", detail, "the owner of the instance sets ai4snow.policy in the instance UI; the CLI never does", found)
    : ok("policy", detail, found);
}
