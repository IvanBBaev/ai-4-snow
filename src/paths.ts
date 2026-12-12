// Where ai-4-snow keeps its files (R-07). Config (instance profiles, the default) and data
// (knowledge, history, spill files, locks) live apart, so bulky data never sits next to
// credentials and never roams:
//   overrides     AI4SNOW_CONFIG / AI4SNOW_DATA, else AI4SNOW_HOME (config = it, data = it/data)
//   Windows       %LOCALAPPDATA%\ai-4-snow\config and \data
//   macOS, Linux  $XDG_CONFIG_HOME or ~/.config/ai-4-snow, $XDG_DATA_HOME or ~/.local/share/ai-4-snow
// Before this layout everything lived in one folder (~/.config/ai-4-snow or AI4SNOW_HOME):
// `ai-4-snow migrate` moves it; other commands only warn.

import path from "node:path";

export type Env = Record<string, string | undefined>;

export interface PathInputs {
  env: Env;
  platform: NodeJS.Platform;
  homedir: string;
}

export interface Paths {
  configDir: string;
  dataDir: string;
  /** The single folder of the old layout, where knowledge/history/out used to live. */
  legacyDir: string;
}

const APP = "ai-4-snow";

export function resolvePaths({ env, platform, homedir }: PathInputs): Paths {
  const join = platform === "win32" ? path.win32.join : path.posix.join;
  const home = env.AI4SNOW_HOME || undefined;
  const legacyDir = home ?? join(homedir, ".config", APP);
  let configDir: string;
  let dataDir: string;
  if (home) {
    configDir = home;
    dataDir = join(home, "data");
  } else if (platform === "win32") {
    const local = env.LOCALAPPDATA || join(homedir, "AppData", "Local");
    configDir = join(local, APP, "config");
    dataDir = join(local, APP, "data");
  } else {
    configDir = join(env.XDG_CONFIG_HOME || join(homedir, ".config"), APP);
    dataDir = join(env.XDG_DATA_HOME || join(homedir, ".local", "share"), APP);
  }
  return {
    configDir: env.AI4SNOW_CONFIG || configDir,
    dataDir: env.AI4SNOW_DATA || dataDir,
    legacyDir,
  };
}

/** Entries of the old layout and where `migrate` puts them. */
export const LEGACY_DATA = ["knowledge", "history", "out"] as const;
export const LEGACY_CONFIG = ["instances", "default"] as const;
