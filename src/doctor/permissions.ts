// doctor's permissions check: who else can read the config folder.

import type { AclReader } from "../acl.js";
import { instancesDir, listInstanceNames, permissionWarnings, type Env } from "../config.js";
import { ok, warn, fail, entryAt, ACCESS_HINT, unreadableInstances, type DoctorCheck } from "./check.js";

/**
 * For cmd.exe: the folder for the user alone, then its profiles back to what they inherit from it.
 * Never the folder without (OI)(CI): its files could end up with no access at all. One line, since
 * the second command would open a closed profile if the first one had failed. The account with its
 * domain: the name alone can be another, local account.
 */
const ACL_HINT =
  "give only your account access, and remove any other group that icacls lists for the folder; in cmd, as one line: " +
  'icacls "<instances folder>" /grant:r "%USERDOMAIN%\\%USERNAME%:(OI)(CI)F" /remove:g *S-1-1-0 *S-1-5-11 *S-1-5-32-545 /inheritance:r ' +
  '&& icacls "<instances folder>\\*.env" /reset';

export function permissionsCheck(env: Env, platform: NodeJS.Platform, readAcl?: AclReader): DoctorCheck {
  const closed = unreadableInstances(env);
  if (closed) return fail("permissions", closed, ACCESS_HINT);
  if (!entryAt(instancesDir(env))) return ok("permissions", "no instances folder yet");
  const names = listInstanceNames(env);
  const warnings = permissionWarnings(names, env, platform, readAcl);
  const exposed = warnings.filter((w) => !/could not be checked/.test(w));
  if (exposed.length)
    return fail("permissions", exposed.join("; "), platform === "win32" ? ACL_HINT : "chmod 700 the instances folder and chmod 600 its .env files");
  if (warnings.length) return warn("permissions", warnings.join("; "), "check the ACL by hand with icacls");
  return ok("permissions", `the instances folder and ${names.length} profile(s) are private to you`);
}
