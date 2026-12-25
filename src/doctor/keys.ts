// doctor's keys check: the key files of this machine.

import path from "node:path";
import { pathsFor, type Env } from "../config.js";
import { inventoryKeys, STATE_DIR, STORIES_DIR } from "../keys.js";
import { historyResultsWarning } from "../history.js";
import { ok, warn, fail, unreadableFolder, ACCESS_HINT, type DoctorCheck } from "./check.js";

/**
 * B-025: the keys behind the history's fingerprints and the stories' value hashes, by presence and
 * count, never a value: the installation key, the instance keys' salts and the story keys.
 */
export function keysCheck(env: Env, platform: NodeJS.Platform, home: string): DoctorCheck {
  const closed = [STATE_DIR, STORIES_DIR].flatMap((name) => {
    const code = unreadableFolder(path.join(home, name));
    return code ? [`${path.join(home, name)} cannot be read (${code})`] : [];
  });
  if (closed.length) return fail("keys", closed.join(", "), ACCESS_HINT);
  const keys = inventoryKeys({ configDir: pathsFor(env, platform).configDir, dataDir: home }, platform);
  const install = {
    absent: "no installation key yet (the first history line that keeps a fingerprint creates it)",
    ok: "the installation key is present",
    bad: "the installation key is unusable",
  }[keys.install];
  const counted = keys.capped ? "at least " : "";
  const detail = `${install}; ${counted}${keys.salts} instance salt(s), ${counted}${keys.storyKeys} story key(s)`;
  const problems = [
    ...(keys.install === "bad" ? ["the installation key is not 64 hex digits in a file: fingerprints are left out"] : []),
    ...(keys.installLoose ? ["the installation key is readable or writable by others"] : []),
    ...(keys.badSalts ? [`${keys.badSalts} salt(s) unusable: that instance's fingerprints are left out`] : []),
    ...(keys.badStoryKeys ? [`${keys.badStoryKeys} story key(s) unusable`] : []),
  ];
  // B-239: the variable that once kept result values is ignored; doctor says so once.
  const ignored = historyResultsWarning(env);
  if (!problems.length && !ignored) return ok("keys", detail);
  return warn(
    "keys",
    [detail, ...problems, ...(ignored ? [ignored] : [])].join("; "),
    !problems.length
      ? "unset AI4SNOW_HISTORY_RESULTS"
      : keys.installLoose && !problems.some((p) => p.includes("unusable") || p.includes("not 64"))
        ? "chmod 600 the installation key (history.key in the config folder)"
        : "the user checks history.key in the config folder and state/<key>/keys.salt and stories/<key>/<story>/story.key in the data folder: a link or a second hard link to it, or a changed file, is what makes it unusable; restore it from a backup, or remove it only to start over (what it keyed then reads unknown)",
  );
}
