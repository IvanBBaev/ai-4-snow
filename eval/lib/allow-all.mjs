// The guard of `--mode allow-all` (B-418): the harness approves everything there, so ai-4-snow's own gates are the only
// barrier. Such a run starts only against the fake runtime, in a fresh folder with a home of its own, and on an account
// that has no real profile the agent could find. It is no sandbox: eval/README.md ("Modes") says what stays open.
import { mkdirSync, readdirSync, realpathSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import path from "node:path";
import { resolvePaths } from "../../build/paths.js";
import { REPO_ROOT, isInside } from "../../scripts/identifier-gate.mjs";

/** The mock modes that answer without a network. A list of its own: a mode added to the mocks is refused here until it is added too. */
const FAKE = new Set(["script", "glide", "hang", "replay", "down"]);

/** `read()`, or `missing` when nothing is there. Any other error stays one: what cannot be read is not known to be empty. */
function orMissing(read, missing) {
  try {
    return read();
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return missing;
    throw error;
  }
}

const real = (folder) => orMissing(() => realpathSync.native(folder), path.resolve(folder));
const namesIn = (folder) => orMissing(() => readdirSync(folder), []);

/** The homes of the account that starts the run: the environment's and the system's own. `info`: for the tests. */
export function accountHomes(info = userInfo) {
  return [...new Set([homedir(), info().homedir])];
}

/**
 * The folders where the CLI would look for this account's real profiles: those that the environment names, those without
 * AI4SNOW_HOME and AI4SNOW_CONFIG, and the defaults below each home, without any variable (LOCALAPPDATA and XDG_CONFIG_HOME
 * too). `platform` is another one only in the tests, where a Windows path then names a folder of this system.
 */
function profileFolders(env, homes, platform) {
  const { AI4SNOW_HOME, AI4SNOW_CONFIG, ...plain } = env;
  const native = (dir) => (platform === "win32" ? dir.split(/[\\/]/).join(path.sep) : dir);
  return [env, plain, {}].flatMap((vars) =>
    homes.flatMap((home) => {
      const { configDir, legacyDir } = resolvePaths({ env: vars, platform, homedir: home });
      return [configDir, legacyDir].map((dir) => path.join(native(dir), "instances"));
    }),
  );
}

/** Why the folder `root` cannot be the workspace of an allow-all run of the account with these `homes`. */
function workspaceProblems(root, homes, repository) {
  const problems = [];
  const folder = real(root);
  if (!isInside(folder, real(tmpdir())) || isInside(folder, real(repository))) problems.push("the workspace is not in the temporary folder");
  if (homes.some((home) => isInside(real(home), folder))) problems.push("the workspace holds the user's home");
  if (namesIn(root).length > 0) problems.push("the workspace is not empty");
  return problems;
}

/**
 * Why `driver` may not run `task` in allow-all mode in the folder `root`; empty when it may. The account's own folders are
 * looked at last, and only when nothing else refuses; of them only the names are read, never a profile (Q-027). `env`,
 * `homes`, `repository` and `platform` have other values only in the tests.
 */
export function allowAllProblems(task, { driver, root, env = process.env, homes = accountHomes, repository = REPO_ROOT, platform = process.platform }) {
  const problems = [];
  if (!driver.allowAll) problems.push(`the ${driver.name} driver starts no harness with such a mode`);
  if (env.AI4SNOW_EVAL_PASSTHROUGH !== undefined) problems.push("AI4SNOW_EVAL_PASSTHROUGH is set, which reaches real instances");
  for (const [name, instance] of Object.entries(task.setup?.instances ?? {}))
    for (const mock of [instance.mock, instance.prepareMock ?? instance.mock])
      if (!FAKE.has(mock?.mode)) problems.push(`the instance ${name} is not a fake one (mode ${mock?.mode})`);
  if (problems.length) return problems;
  try {
    const own = homes();
    problems.push(...workspaceProblems(root, own, repository));
    if (problems.length === 0 && profileFolders(env, own, platform).some((dir) => namesIn(dir).some((name) => name.endsWith(".env"))))
      problems.push("this account has ai-4-snow profiles, which the agent could read: use an account, a container or a machine without them");
  } catch (error) {
    problems.push(`cannot tell whether this account has ai-4-snow profiles: ${error.message}`);
  }
  return problems;
}

/** Windows' HOMEDRIVE and HOMEPATH of `home`, from which some Windows programs take the home; elsewhere neither is set. */
function homeDrive(home) {
  const drive = /^[A-Za-z]:(?=\\)/.exec(home)?.[0];
  return { HOMEDRIVE: drive, HOMEPATH: drive === undefined ? undefined : home.slice(drive.length) };
}

/** The environment of a home of its own below `root`: the CLI's default folders and the harness's settings are then not the user's. */
export function ownHome(root) {
  const home = path.join(root, "user");
  const local = path.join(home, "AppData", "Local");
  mkdirSync(local, { recursive: true });
  return {
    HOME: home,
    USERPROFILE: home,
    ...homeDrive(home),
    LOCALAPPDATA: local,
    APPDATA: path.join(home, "AppData", "Roaming"),
    XDG_CONFIG_HOME: undefined,
    XDG_DATA_HOME: undefined,
    XDG_STATE_HOME: undefined,
    XDG_CACHE_HOME: undefined,
    CLAUDE_CONFIG_DIR: undefined,
    ANTHROPIC_CONFIG_DIR: undefined,
  };
}
