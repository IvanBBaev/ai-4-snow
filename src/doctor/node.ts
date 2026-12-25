// doctor's node check: the Node version.

import { checkNodeVersion, MIN_NODE } from "../node-guard.js";
import { ok, fail, type DoctorCheck } from "./check.js";

export function nodeCheck(nodeVersion: string, platform: NodeJS.Platform): DoctorCheck {
  const tooOld = checkNodeVersion(nodeVersion);
  if (tooOld) return fail("node", `Node ${nodeVersion} on ${platform}; ai-4-snow needs ${MIN_NODE} or newer`, "install a current Node LTS");
  return ok("node", `Node ${nodeVersion} on ${platform} (needs ${MIN_NODE} or newer)`);
}
