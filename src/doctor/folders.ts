// doctor's folders check: where the config and data folders are.

import { homedir } from "node:os";
import path from "node:path";
import { pathsFor, type Env } from "../config.js";
import { ok, warn, fail, unreadableFolder, ACCESS_HINT, inside, type DoctorCheck } from "./check.js";

/** The variable that chose each folder (as resolvePaths reads them), when it is not where it is without any. */
function relocations(env: Env, platform: NodeJS.Platform): { dir: string; by: string }[] {
  const { configDir, dataDir } = pathsFor(env, platform);
  const usual = pathsFor({}, platform);
  const system = platform === "win32" ? ["LOCALAPPDATA", "LOCALAPPDATA"] : ["XDG_CONFIG_HOME", "XDG_DATA_HOME"];
  return [
    { dir: configDir, usual: usual.configDir, names: ["AI4SNOW_CONFIG", "AI4SNOW_HOME", system[0]!] },
    { dir: dataDir, usual: usual.dataDir, names: ["AI4SNOW_DATA", "AI4SNOW_HOME", system[1]!] },
  ].flatMap((folder) => {
    const by = folder.names.find((name) => env[name]);
    return by && folder.dir !== folder.usual ? [{ dir: folder.dir, by }] : [];
  });
}

export function foldersCheck(env: Env, platform: NodeJS.Platform, cwd: string): DoctorCheck {
  const { configDir, dataDir } = pathsFor(env, platform);
  const overrides = ["AI4SNOW_HOME", "AI4SNOW_CONFIG", "AI4SNOW_DATA"].filter((name) => env[name]);
  const detail = `config ${configDir}, data ${dataDir}${overrides.length ? ` (set by ${overrides.join(", ")})` : ""}`;
  const unusable = [configDir, dataDir].map((dir) => ({ dir, code: unreadableFolder(dir) })).filter(({ code }) => code);
  const notDirs = unusable.filter(({ code }) => code === "ENOTDIR").map(({ dir }) => dir);
  if (notDirs.length) return fail("folders", `${detail}; not a folder: ${notDirs.join(", ")}`, "move the file away; ai-4-snow creates its folders when needed");
  if (unusable.length) return fail("folders", `${detail}; ${unusable.map(({ dir, code }) => `${dir} cannot be read (${code})`).join(", ")}`, ACCESS_HINT);
  // Only a relocation counts, and not from the home folder or above, where the defaults live.
  // A relative HOME names no home folder: from the working folder it would turn the check off.
  const { isAbsolute } = platform === "win32" ? path.win32 : path.posix;
  const homes = [env.HOME, env.USERPROFILE, homedir()].filter((dir): dir is string => dir !== undefined && isAbsolute(dir));
  const within = homes.some((home) => inside(home, cwd, platform, cwd)) ? [] : relocations(env, platform).filter(({ dir }) => inside(dir, cwd, platform, cwd));
  if (within.length) {
    return warn(
      "folders",
      `${detail}; inside the working folder through ${[...new Set(within.map(({ by }) => by))].join(" and ")}`,
      "profiles, history and knowledge do not belong in a repository: check who set the variable (editor or terminal settings of the workspace) and point it outside",
    );
  }
  const roaming = env.APPDATA;
  if (platform === "win32" && roaming && [configDir, dataDir].some((dir) => inside(dir, roaming, platform, cwd))) {
    return warn(
      "folders",
      `${detail}; under %APPDATA%, which roams to file servers and backups`,
      "use %LOCALAPPDATA% (unset AI4SNOW_HOME/AI4SNOW_CONFIG/AI4SNOW_DATA, or point them there)",
    );
  }
  return ok("folders", detail);
}
