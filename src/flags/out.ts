// Where a run document goes when stdout is not the place for it (B-919's flag file for B-238,
// Variant B): the stdout budget, the --out file and the spill files, moved here from src/cli.ts
// unchanged; printRun in cli.ts calls them. B-238 fills outTarget; until then it refuses.

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Env } from "../config.js";
import { ConfigError, UsageError } from "../errors.js";
import { notBuiltFlag } from "./not-built.js";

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
      const target = path.resolve(ctx.deps.cwd?.() ?? process.cwd(), ctx.values.out);
      mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, full, { mode: 0o600 });
      file = target;
    } catch (error) {
      warnings.push(`--out not written: ${(error as { code?: string }).code ?? String(error)}`);
    }
  }
  if (!file) {
    const primary = path.join(ctx.home, "out");
    try {
      file = writeSpill(primary, instance, at, full);
    } catch (error) {
      const fallback = path.join(ctx.deps.cwd?.() ?? process.cwd(), ".ai4snow", "out");
      warnings.push(`${primary} not writable (${(error as { code?: string }).code ?? "error"}); spilled to ${fallback}`);
      try {
        file = writeSpill(fallback, instance, at, full);
      } catch (again) {
        warnings.push(`spill not written: ${(again as { code?: string }).code ?? String(again)}`);
      }
    }
  }
  return { file, warnings };
}

/**
 * B-238 fills this: the --out target, checked before any request. A target that exists (a file,
 * a folder or a link) and a linked parent are refused, exit 64 with nothing sent; the write then
 * uses `wx`, and a file that appeared meanwhile is kept while the document goes to
 * `.ai4snow/out/` with a warning naming both paths. Returns the target's absolute path, undefined
 * without --out. Not called before B-238: until then it refuses `not-built`.
 */
export function outTarget(_ctx: OutContext): string | undefined {
  return notBuiltFlag("B-238");
}
