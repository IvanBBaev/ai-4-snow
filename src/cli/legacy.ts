// The files of the old single-folder layout: dispatch warns about them, `migrate` moves them.
import { existsSync } from "node:fs";
import path from "node:path";
import { pathsFor } from "../config.js";
import { LEGACY_CONFIG, LEGACY_DATA } from "../paths.js";
import type { CliDeps } from "./context.js";

export interface Moved {
  item: string;
  from: string;
  to: string;
}

/** Entries of the old single-folder layout that are still there, with their new places. */
export function legacyEntries(ctx: { deps: CliDeps }): Moved[] {
  const { configDir, dataDir, legacyDir } = pathsFor(ctx.deps.env, ctx.deps.platform);
  const entries: Moved[] = [];
  for (const item of LEGACY_DATA) {
    const from = path.join(legacyDir, item);
    const to = path.join(dataDir, item);
    if (from !== to && existsSync(from)) entries.push({ item, from, to });
  }
  for (const item of LEGACY_CONFIG) {
    const from = path.join(legacyDir, item);
    const to = path.join(configDir, item);
    if (from !== to && existsSync(from)) entries.push({ item, from, to });
  }
  return entries;
}
