import { cpSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { pathsFor } from "../config.js";
import { EXIT } from "../errors.js";
import { print, type Handler } from "../cli/context.js";
import { legacyEntries, type Moved } from "../cli/legacy.js";

/** Moves one entry; a rename across volumes falls back to copy + remove. */
function moveEntry(from: string, to: string): void {
  mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
  try {
    renameSync(from, to);
  } catch (error) {
    if ((error as { code?: string }).code !== "EXDEV") throw error;
    cpSync(from, to, { recursive: true, preserveTimestamps: true });
    rmSync(from, { recursive: true, force: true });
  }
}

export const handler: Handler = (ctx) => {
  const { configDir, dataDir } = pathsFor(ctx.deps.env, ctx.deps.platform);
  const moved: Moved[] = [];
  const skipped: (Moved & { reason: string })[] = [];
  for (const entry of legacyEntries(ctx)) {
    if (existsSync(entry.to)) {
      skipped.push({ ...entry, reason: "the target already exists; merge or remove one of them by hand" });
      continue;
    }
    moveEntry(entry.from, entry.to);
    moved.push(entry);
  }
  print(ctx, { v: 1, command: "migrate", ok: true, configDir, dataDir, moved, skipped });
  return EXIT.ok;
};
