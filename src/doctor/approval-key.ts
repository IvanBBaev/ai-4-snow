// doctor's approval-key check, and the key's fingerprint for the policy check.

import type { AclReader } from "../acl.js";
// Type only: approval/ is loaded at the point of use (B-919).
import type * as ApprovalKeyFile from "../approval/key-file.js";
import { CliError } from "../errors.js";
import { ok, warn, type DoctorCheck, type DoctorInputs } from "./check.js";

/**
 * The person's approval key (B-913): whether one exists, its fingerprint and NEW KEY (by the key's createdAt and its
 * file's change time). No key is no
 * problem (only `story approve` and `story frame` need one); a key file outside approval-key.v1, or open to others, warns.
 */
export function approvalKeyCheck(
  keys: typeof ApprovalKeyFile,
  dir: string | undefined,
  platform: NodeJS.Platform,
  nowMs: number,
  readAcl?: AclReader,
): DoctorCheck {
  const { defaultKeyDir, isNewKey, readKeyState } = keys;
  const init = "the person runs `ai-4-snow approval-key init` in their own terminal";
  let state;
  try {
    state = readKeyState(dir ?? defaultKeyDir(platform), readAcl ? { readAcl } : {});
  } catch (error) {
    // A key file that is refused, or a folder that cannot be found or read, warns; a fault of ai-4-snow is thrown.
    if (!(error instanceof CliError)) throw error;
    return warn("approval-key", `the approval key: ${error.message}`, error.hint ?? init);
  }
  if (!state) return ok("approval-key", `no approval key yet (${init} once a story needs one)`);
  const { record, newSince } = state;
  const fresh = isNewKey(newSince, nowMs) ? "; NEW KEY: made or changed in the last 24 hours, check that the person made it" : "";
  return ok("approval-key", `the approval key ${record.keyFp}, made ${record.createdAt}${fresh}`);
}

/** The fingerprint of the local approval key; undefined without one, or when it cannot be read, which the approval-key check reports. */
export function localKeyFp(keys: typeof ApprovalKeyFile, inputs: Pick<DoctorInputs, "approvalKeyDir" | "platform" | "readAcl">): string | undefined {
  try {
    return keys.readKeyState(inputs.approvalKeyDir ?? keys.defaultKeyDir(inputs.platform), inputs.readAcl ? { readAcl: inputs.readAcl } : {})?.record.keyFp;
  } catch {
    return undefined;
  }
}
