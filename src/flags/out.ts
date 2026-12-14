// Where a run document goes when stdout is not the place for it (B-919's flag file for B-238,
// Variant B): the stdout budget, the --out file and the spill files, moved here from src/cli.ts
// unchanged; printRun in cli.ts calls them. B-238: the --out target is never overwritten, and no write follows a link.

import { lstatSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Env } from "../config.js";
import { ConfigError, UsageError } from "../errors.js";

/** What this file reads of the CLI's Context: a structural subset, so it never imports cli.ts. */
export interface OutContext {
  values: { out?: string; "max-stdout"?: string };
  deps: { env: Env; now: () => number; cwd?: () => string };
  /** The data folder; spill files go to its out/ folder. */
  home: string;
}

const DEFAULT_MAX_STDOUT = 16_384;
const MIN_MAX_STDOUT = 1_024;

/** The stdout budget: --max-stdout, else AI4SNOW_MAX_STDOUT, else 16 KB. Checked before any request. */
export function maxStdout(ctx: { values: OutContext["values"]; deps: { env: Env } }): number {
  const fromFlag = ctx.values["max-stdout"];
  const raw = fromFlag ?? ctx.deps.env.AI4SNOW_MAX_STDOUT;
  if (raw === undefined || raw === "") return DEFAULT_MAX_STDOUT;
  const bytes = Number(raw);
  if (Number.isInteger(bytes) && bytes >= MIN_MAX_STDOUT) return bytes;
  const message = `${fromFlag !== undefined ? "--max-stdout" : "AI4SNOW_MAX_STDOUT"} must be a whole number of bytes, at least ${MIN_MAX_STDOUT}`;
  throw fromFlag !== undefined ? new UsageError(message) : new ConfigError(message);
}

/** Writes `text` (mode 0600) to a new file in `dir` named after the instance and the time. */
export function writeSpill(dir: string, instance: string, at: number, text: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stamp = new Date(at).toISOString().replace(/[:.]/g, "-");
  for (let n = 0; ; n++) {
    const file = path.join(dir, `${instance}-${stamp}${n ? `-${n}` : ""}.json`);
    try {
      writeFileSync(file, text, { mode: 0o600, flag: "wx" });
      return file;
    } catch (error) {
      if ((error as { code?: string }).code !== "EEXIST" || n > 100) throw error;
    }
  }
}

/**
 * printRun's file for a run document above the stdout budget, or for any with --out: the --out
 * file, else a spill file in the data folder's out/, else in ./.ai4snow/out/. The script already
 * ran, so a failed write is a warning: `warnings` say what was not written, and `file` is
 * undefined when nothing was.
 */
export function writeRunFile(ctx: OutContext, instance: string, full: string): { file?: string; warnings: string[] } {
  const warnings: string[] = [];
  let file: string | undefined;
  const at = ctx.deps.now();
  if (ctx.values.out) {
    try {
      const target = path.resolve(cwdOf(ctx), ctx.values.out);
      refuseLinks(cwdOf(ctx), target);
      if (target.startsWith(path.join(cwdOf(ctx), ".ai4snow") + path.sep)) ensureWorkdir(cwdOf(ctx));
      mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      refuseLinks(cwdOf(ctx), target);
      writeFileSync(target, full, { mode: 0o600, flag: "wx" });
      file = target;
    } catch (error) {
      if ((error as { code?: string }).code === "EEXIST") {
        // A file appeared since the check: it stays, and the document goes to the local spill folder.
        try {
          file = spillLocal(ctx, instance, at, full);
          warnings.push(`--out ${ctx.values.out} appeared meanwhile and was kept; the document is at ${file}`);
        } catch (again) {
          warnings.push(`--out not written: it exists, and the spill failed (${(again as { code?: string }).code ?? String(again)})`);
        }
      } else warnings.push(`--out not written: ${(error as { code?: string }).code ?? (error as Error).message}`);
    }
  }
  if (!file) {
    const primary = path.join(ctx.home, "out");
    try {
      file = writeSpill(primary, instance, at, full);
    } catch (error) {
      const fallback = path.join(cwdOf(ctx), ".ai4snow", "out");
      warnings.push(`${primary} not writable (${(error as { code?: string }).code ?? "error"}); spilled to ${fallback}`);
      try {
        file = spillLocal(ctx, instance, at, full);
      } catch (again) {
        warnings.push(`spill not written: ${(again as { code?: string }).code ?? String(again)}`);
      }
    }
  }
  return { file, warnings };
}

function entry(file: string): ReturnType<typeof lstatSync> | undefined {
  try {
    return lstatSync(file);
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * Refuses (exit 64) when `target` or a folder above it is a link, existing or dangling. Below `root`
 * every folder from `root` down is checked (B-254's rule); a target outside `root` is checked at its own folder.
 */
export function refuseLinks(root: string, target: string): void {
  const base = path.resolve(root);
  const full = path.resolve(target);
  const rel = path.relative(base, full);
  const inside = rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
  const start = inside ? base : path.dirname(path.dirname(full));
  let current = start;
  for (const part of path.relative(start, full).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    if (entry(current)?.isSymbolicLink()) throw new UsageError(`${current} is a link; the CLI writes nothing through a link`);
  }
}

/** `<cwd>/.ai4snow/`, created 0700 with a `.gitignore` of `*` (exclusive create) before any CLI write there; what exists stays as it is. */
export function ensureWorkdir(cwd: string): string {
  const dir = path.join(cwd, ".ai4snow");
  const found = entry(dir);
  if (found?.isSymbolicLink()) throw new UsageError(`${dir} is a link; the CLI writes nothing through a link`);
  if (found && !found.isDirectory()) throw new UsageError(`${dir} exists and is not a folder`);
  if (!found) mkdirSync(dir, { mode: 0o700 });
  try {
    writeFileSync(path.join(dir, ".gitignore"), "*\n", { mode: 0o600, flag: "wx" });
  } catch (error) {
    if ((error as { code?: string }).code !== "EEXIST") throw error;
  }
  return dir;
}

function cwdOf(ctx: OutContext): string {
  return ctx.deps.cwd?.() ?? process.cwd();
}

/** Spills into `./.ai4snow/out/`, creating `.ai4snow/` and its `.gitignore` first. */
function spillLocal(ctx: OutContext, instance: string, at: number, text: string): string {
  const cwd = cwdOf(ctx);
  ensureWorkdir(cwd);
  const dir = path.join(cwd, ".ai4snow", "out");
  refuseLinks(cwd, dir);
  return writeSpill(dir, instance, at, text);
}

/**
 * The --out target, checked before any request: refused (exit 64, nothing sent) when it exists (a
 * file, a folder or a link) or a folder above it is a link. Returns its absolute path, undefined without --out.
 */
export function outTarget(ctx: OutContext): string | undefined {
  if (!ctx.values.out) return undefined;
  const target = path.resolve(cwdOf(ctx), ctx.values.out);
  refuseLinks(cwdOf(ctx), target);
  if (entry(target)) throw new UsageError(`--out ${ctx.values.out} already exists; --out never overwrites. Choose a new file name`);
  return target;
}
