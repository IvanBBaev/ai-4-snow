// doctor's layout check: what older versions left behind.

import path from "node:path";
import { pathsFor, type Env } from "../config.js";
import { LEGACY_CONFIG, LEGACY_DATA } from "../paths.js";
import { ok, warn, entryAt, type DoctorCheck } from "./check.js";

export function layoutCheck(env: Env, platform: NodeJS.Platform): DoctorCheck {
  const { configDir, dataDir, legacyDir } = pathsFor(env, platform);
  const left = [
    ...LEGACY_DATA.filter((item) => path.join(legacyDir, item) !== path.join(dataDir, item)),
    ...LEGACY_CONFIG.filter((item) => path.join(legacyDir, item) !== path.join(configDir, item)),
  ].filter((item) => entryAt(path.join(legacyDir, item)));
  if (left.length) return warn("layout", `files of the old single-folder layout are not used: ${left.join(", ")}`, "ai-4-snow migrate");
  return ok("layout", "no files of the old layout");
}
