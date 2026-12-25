// Where a run document goes when stdout is not the place for it (B-919's flag file for B-238,
// Variant B): the stdout budget, the --out file and the spill files, moved here from src/cli.ts
// unchanged; printRun in commands/run.ts calls them. B-238: the --out target is never overwritten, and no write follows a link.
// B-959: where a document may go is the cell of src/policy.ts's sink table for the class in force. On `confidential` that is
// the store only, which is the data folder's out/ until B-242 builds its objects.

import { lstatSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Env } from "../config.js";
import { ConfigError, UsageError } from "../errors.js";
import { classInForce, floorText, sinkPolicy, type ClassFloor, type DataPolicy } from "../policy.js";
import { ownerOf } from "../stores.js";

/** What this file reads of the CLI's Context: a structural subset, so it never imports cli.ts. */
export interface OutContext {
  values: { out?: string; "max-stdout"?: string };
  deps: { env: Env; now: () => number; cwd?: () => string; platform?: NodeJS.Platform };
  /** The data folder; spill files go to its out/ folder. */
  home: string;
}

/** Whose document it is, and the policy in force for it when it is asked. */
export interface OutProfile {
  name: string;
  policy: Pick<DataPolicy, "dataClass" | "declared" | "raisedBy" | "sinks">;
  /** The class went up: a later command may remove from the local folders what was kept until then (B-271), this document too. */
  swept?: boolean;
}

/** The `confidential` cells, whatever class is recorded: `declared` and `raisedBy` only say why. */
const confidentially = (declared: DataPolicy["declared"], raisedBy: ClassFloor[]): OutProfile["policy"] => ({
  dataClass: "confidential",
  declared,
  raisedBy,
  sinks: sinkPolicy("confidential", true, false),
});

/** The profile of a document, its policy from `read`; one that does not read, such as a profile removed during the run, counts as `confidential`. */
export function outProfile(name: string, read: () => { policy: OutProfile["policy"]; due: boolean }): OutProfile {
  try {
    const { policy, due } = read();
    return { name, policy, ...(due ? { swept: true } : {}) };
  } catch {
    return { name, policy: confidentially("confidential", []) };
  }
}

/** What a run knows of its class besides the stored record (B-959). */
export interface RunClass {
  /** The policy in force when its script was sent. */
  before: OutProfile["policy"];
  /** What it reported that raises the class and no record holds. */
  unheld: ClassFloor[];
  /** The record took what the run reported. */
  observed: boolean;
  /** What it reported raises the class it started with, recorded or not. */
  raised: boolean;
}

/**
 * The profile of the document of a run that was sent: `now`, read after it, unless the run knows better. A raise it
 * reported that no record holds, a record that could not be brought up to date, and a class that was `confidential` when
 * it started each give the `confidential` cells; `warning` says so.
 */
export function ranProfile(now: OutProfile, run: RunClass): { profile: OutProfile; warning?: string } {
  const { name, policy } = now;
  // A profile that no longer reads says nothing of a raise that is due: the run's report does.
  if (policy.dataClass === "confidential") return { profile: run.raised ? { ...now, swept: true } : now };
  const placed = "a file with this run's document goes only where confidential allows";
  const strict = (warning: string): { profile: OutProfile; warning: string } => ({
    profile: { name, policy: confidentially(policy.dataClass, run.unheld), swept: now.swept || run.unheld.length > 0 },
    warning,
  });
  if (run.unheld.length) {
    return strict(
      `this run reported that the class of "${name}" goes up (${floorText(run.unheld)}), and its class record does not hold that: ` +
        `${placed}, but the next command starts from ${policy.dataClass}. Tell the user`,
    );
  }
  if (!run.observed) return strict(`the class record of "${name}" was not brought up to date, so ${placed}`);
  if (run.before.dataClass === "confidential") return strict(`the class of "${name}" was confidential when this run started, so ${placed}`);
  return { profile: now };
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

/** The name of a spill file, which tells the store registry whose it is. */
const spillName = (instance: string, at: number, n = 0): string => `${instance}-${new Date(at).toISOString().replace(/[:.]/g, "-")}${n ? `-${n}` : ""}.json`;

/** Writes `text` (mode 0600) to a new file in `dir` named after the instance and the time. */
export function writeSpill(dir: string, instance: string, at: number, text: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (let n = 0; ; n++) {
    const file = path.join(dir, spillName(instance, at, n));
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
 * file, else a spill file in the data folder's out/, else in ./.ai4snow/out/ where the class lets the
 * working folder have one. The script already ran, so a failed write is a warning: `warnings` say what
 * was not written, and `file` is undefined when nothing was. `profile` is read after the run, which may
 * have raised the class: an --out path that was free before it is then not written. `full` is what --out keeps
 * (unmasked after `--allow DATA-SECRET-FIELD`); a spill file holds `masked`, as the spill object does (B-242).
 */
export function writeRunFile(ctx: OutContext, profile: OutProfile, full: string, masked: string = full): { file?: string; warnings: string[] } {
  const { file, chosen, warnings } = writeDocument(ctx, profile, full, masked);
  if (file && profile.swept && (!chosen || inStore(ctx, profile.name, file)))
    warnings.push(`a later command may remove ${file}, because the class went up: read it first`);
  return { ...(file ? { file } : {}), warnings };
}

/** writeRunFile's file; `chosen`: it is the one --out names. */
function writeDocument(ctx: OutContext, profile: OutProfile, full: string, masked: string): { file?: string; chosen?: boolean; warnings: string[] } {
  const warnings: string[] = [];
  let file: string | undefined;
  const at = ctx.deps.now();
  const instance = profile.name;
  const { workingFolder } = profile.policy.sinks.spill;
  /** The data folder's out/. Where the working folder may have nothing, that folder is no link to elsewhere either. */
  const primary = path.join(ctx.home, "out");
  const spillStore = (): string => {
    if (!workingFolder) {
      refuseLinks(ctx.home, primary);
      mkdirSync(primary, { recursive: true, mode: 0o700 });
      refuseLinks(ctx.home, primary);
    }
    return writeSpill(primary, instance, at, masked);
  };
  if (ctx.values.out) {
    try {
      const target = path.resolve(cwdOf(ctx), ctx.values.out);
      refuseOutsideStore(ctx, profile, target);
      refuseLinks(cwdOf(ctx), target);
      refuseBelowFile(target);
      if (target.startsWith(path.join(cwdOf(ctx), ".ai4snow") + path.sep)) ensureWorkdir(cwdOf(ctx));
      mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      refuseLinks(cwdOf(ctx), target);
      writeFileSync(target, full, { mode: 0o600, flag: "wx" });
      return { file: target, chosen: true, warnings };
    } catch (error) {
      if ((error as { code?: string }).code === "EEXIST") {
        // A file appeared since the check: it stays, and the document goes to the local spill folder, or the store.
        try {
          file = workingFolder ? spillLocal(ctx, instance, at, masked) : spillStore();
          warnings.push(`--out ${ctx.values.out} appeared meanwhile and was kept; the document is at ${file}`);
        } catch (again) {
          warnings.push(`--out not written: it exists, and the spill failed (${(again as { code?: string }).code ?? String(again)})`);
        }
      } else warnings.push(`--out not written: ${(error as { code?: string }).code ?? (error as Error).message}`);
    }
  }
  if (!file) {
    try {
      file = spillStore();
    } catch (error) {
      const why = `${primary} not writable (${(error as { code?: string }).code ?? (error as Error).message})`;
      if (!workingFolder) {
        warnings.push(`${why}; nothing was written: the class is ${classInForce(profile.policy)}, so the working folder gets no copy`);
        return { warnings };
      }
      try {
        const fallback = path.join(cwdOf(ctx), ".ai4snow", "out");
        warnings.push(`${why}; spilled to ${fallback}`);
        file = spillLocal(ctx, instance, at, masked);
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
    const { code } = error as { code?: string };
    if (code === "ENOENT") return undefined;
    if (code === "ENOTDIR") throw new UsageError(`${file} lies below a file, not a folder`);
    throw error;
  }
}

/**
 * Refuses (exit 64) a `target` below something that is no folder. Asked of the nearest entry above it that exists, as
 * Windows calls a name below a file missing, where the others say that the file is no folder. A link to a folder is a
 * folder here: refuseLinks, called first, says which links are refused.
 */
function refuseBelowFile(target: string): void {
  for (let file = target, dir = path.dirname(file); dir !== file; file = dir, dir = path.dirname(file)) {
    try {
      if (statSync(dir).isDirectory()) return;
    } catch (error) {
      // No option of statSync: with throwIfNoEntry, Node 22.13 still throws ENOTDIR and later versions do not.
      if (["ENOENT", "ENOTDIR"].includes((error as { code?: string }).code ?? "")) continue;
      throw error;
    }
    throw new UsageError(`${target} lies below a file, not a folder`);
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
 * Refuses (exit 64) an --out target outside the store where the class keeps run documents nowhere else (B-959). In the
 * store it has the name of one of the instance's own files, so that raising the class and `forget` find it (src/stores.ts).
 */
function refuseOutsideStore(ctx: OutContext, { name, policy }: OutProfile, target: string): void {
  if (policy.sinks.out !== "store") return;
  if (inStore(ctx, name, target)) return;
  const store = path.join(path.resolve(ctx.home), "out");
  const free = path.join(store, spillName(name, ctx.deps.now()));
  const argument = takes(ctx, free) ? quoted(free, ctx.deps.platform ?? process.platform) : undefined;
  throw new UsageError(
    `the class of "${name}" is ${classInForce(policy)}, so --out writes only into the store (${store}), under a name the store gives`,
    "run it without --out: a document above the stdout budget (--max-stdout) goes into the store by itself" +
      (argument === undefined ? "" : `. Or name a new file there: --out ${argument}`),
  );
}

/** Whether `file` is, by its path and name, one of the instance's own run documents in the store. */
function inStore(ctx: OutContext, name: string, file: string): boolean {
  const owner = ownerOf("data", path.relative(path.resolve(ctx.home), file).split(path.sep).join("/"));
  return owner !== undefined && "store" in owner && owner.store === "spill" && owner.instance?.toLowerCase() === name.toLowerCase();
}

/** Whether an --out file at `target` would pass the checks for links and for a file that is there. */
function takes(ctx: OutContext, target: string): boolean {
  try {
    refuseLinks(cwdOf(ctx), target);
    refuseBelowFile(target);
    return !entry(target);
  } catch {
    return false;
  }
}

/**
 * A path as one argument of a shell command: as it stands when no shell reads it otherwise, else in quotes. On Windows
 * undefined for a path that PowerShell or cmd would expand inside double quotes, as no quoting serves both.
 */
export function quoted(file: string, platform: NodeJS.Platform): string | undefined {
  if (platform === "win32") return /[$`%"]/.test(file) ? undefined : `"${file}"`;
  return /^[\w@%+=:,./-]+$/.test(file) ? file : `'${file.replaceAll("'", `'\\''`)}'`;
}

/**
 * The --out target, checked before any request: refused (exit 64, nothing sent) when the class keeps run
 * documents in the store only and it is elsewhere, when it exists (a file, a folder or a link) or a folder
 * above it is a link or no folder, or when the system cannot look the path up (a name that is too long, a folder it may not enter).
 * Returns its absolute path, undefined without --out.
 */
export function outTarget(ctx: OutContext, profile: OutProfile): string | undefined {
  if (!ctx.values.out) return undefined;
  const target = path.resolve(cwdOf(ctx), ctx.values.out);
  refuseOutsideStore(ctx, profile, target);
  let taken: boolean;
  try {
    refuseLinks(cwdOf(ctx), target);
    refuseBelowFile(target);
    taken = entry(target) !== undefined;
  } catch (error) {
    if (error instanceof UsageError) throw error;
    throw new UsageError(`--out ${ctx.values.out} cannot be looked up (${(error as { code?: string }).code ?? String(error)}). Choose another file`);
  }
  if (taken) throw new UsageError(`--out ${ctx.values.out} already exists; --out never overwrites. Choose a new file name`);
  return target;
}
