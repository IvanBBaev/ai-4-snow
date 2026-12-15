// Which knowledge build `run` and `check` read (B-919's flag file; FIX-033). resolveOnce resolves it
// once per command, with its meta, before the analyzer; the target, the analyzer, the run's domain,
// its warnings and its `kb` field all take that build, so a discover that publishes another one
// meanwhile changes none of them. With `run --kb` it is the build checkKb accepted, which the run
// keeps to its end (FIX-040); kbBuild, the entry check, stays the strict findBuild.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  BUILD_ID,
  BUILDS_DIR,
  CURRENT_FILE,
  currentBuild,
  findBuild,
  knowledgeDir,
  readCurrent,
  readMeta,
  type CurrentKnowledge,
  type KnowledgeMeta,
  type Snapshot,
} from "../knowledge/store.js";

/** What these functions read of the CLI's Context: a structural subset, so this file never imports cli.ts. */
export interface BuildContext {
  /** The data folder, which holds the knowledge. */
  home: string;
}

/** What they read of `run --kb <build_id>`'s check (cli.ts's checkKb): the build it accepted, and that build's meta. */
export interface KbBuild {
  build: Snapshot;
  meta: KnowledgeMeta | undefined;
}

/** The one build a command reads (resolveOnce). */
export interface ResolvedBuild {
  /** The build with its meta, as both were when the command started: what its output describes. */
  known?: CurrentKnowledge;
  /** The files of {@link RULE_FILES} that its meta counts rows for and the build no longer has. */
  gone: string[];
  /** The warnings that name a build with files gone. */
  warnings: string[];
}

/**
 * `run` and `check` (FIX-033): the build this command reads, resolved once, before the analyzer:
 * the `--kb` build checkKb accepted, else the instance's current one. R-09 (OD-37): check writes
 * nothing outside `.ai4snow/`, so with `migrate: false` an old layout is read where it is, not moved.
 */
export function resolveOnce(ctx: BuildContext, name: string | undefined, kb: KbBuild | undefined, options: { migrate?: boolean } = {}): ResolvedBuild {
  if (!name) return { gone: [], warnings: [] };
  const known = kb ? { build: kb.build, meta: kb.meta } : readCurrent(name, ctx.home, options);
  const warnings: string[] = [];
  const warn = (id: string, text: string): void => void warnings.push(`knowledge build ${id} of instance "${name}" ${text}. ${rebuildAdvice(name)}`);
  // The build current.txt names lost its meta.json: the store took the newest complete one instead, if any.
  const lost = kb ? undefined : lostBuild(knowledgeDir(name, ctx.home), known?.build.id);
  if (lost) warn(lost.id, `${lost.why}: ${known ? `the newest complete build, ${known.build.id}, was taken in its place` : NOT_CHECKED}`);
  if (known && !known.meta) warn(known.build.id, `cannot be used (its meta.json does not read, or another version of ai-4-snow wrote it): ${NOT_CHECKED}`);
  const gone = known ? missingFiles(known) : [];
  if (known && gone.length) warn(known.build.id, `is not whole (no ${gone.map((file) => `${file}.tsv`).join(", ")}): ${effectOf(gone)}`);
  return { ...(known ? { known } : {}), gone, warnings };
}

/** What a warning says of a script that the knowledge rules did not judge. */
export const NOT_CHECKED = "the script was not checked against the instance's knowledge";

/** The end of each warning about a build that was not used, or not whole. */
export const rebuildAdvice = (name: string): string => `Ask the user whether to rebuild it: ai-4-snow discover -i ${name}`;

/** The files the target and the knowledge rules read (src/knowledge/schema.ts); without one, its rows read as none. */
const RULE_FILES = ["tables", "fields", "choices", "scopes", "script_includes"];

/** The {@link RULE_FILES} its meta counts rows for and the build no longer has. */
function missingFiles({ build, meta }: CurrentKnowledge): string[] {
  return meta ? RULE_FILES.filter((file) => (meta.counts[file] ?? 0) > 0 && !existsSync(path.join(build.dir, `${file}.tsv`))) : [];
}

/** What a build without these files does to the verdict (judgeWith and judgeTarget in cli.ts). */
function effectOf(gone: readonly string[]): string {
  const skipped = "the checks that need it were skipped";
  return gone.includes("tables") ? `${skipped} for a script that reads, and one that writes is refused for each table it names` : skipped;
}

/**
 * The build current.txt names when its meta.json is gone, and why it was not taken; undefined
 * while it is the one that was. Asked again before it is called lost: a discover may have
 * published another one since, and pruned this one.
 */
function lostBuild(root: string, taken: string | undefined): { id: string; why: string } | undefined {
  const id = pointedBuild(root);
  if (id === undefined || id === taken) return undefined;
  const dir = path.join(root, BUILDS_DIR, id);
  if (existsSync(path.join(dir, "meta.json")) || pointedBuild(root) !== id) return undefined;
  return { id, why: existsSync(dir) ? "has no meta.json" : "is gone" };
}

/** The build id in current.txt; undefined without one. */
function pointedBuild(root: string): string | undefined {
  try {
    const id = readFileSync(path.join(root, CURRENT_FILE), "utf8").trim();
    return BUILD_ID.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

/** `probe` (knowledgeReport): the current build's meta; none means the knowledge is missing. */
export function currentMeta(ctx: BuildContext, name: string): KnowledgeMeta | undefined {
  return readMeta(name, ctx.home);
}

/**
 * markLive, after a run: the build current.txt names now, which STALE.md describes. Only that file,
 * never the run's output: a discover may have published a build since the run resolved its own.
 */
export function liveKnowledge(ctx: BuildContext, name: string): CurrentKnowledge | undefined {
  return readCurrent(name, ctx.home);
}

/** checkKb: the build `--kb <id>` names, when a run may start on it: complete, current or kept, and not withdrawn for an older masking (findBuild, FIX-040). */
export function kbBuild(ctx: BuildContext, name: string, id: string): Snapshot | undefined {
  return findBuild(name, id, ctx.home);
}

/** checkKb: the instance's current build, which its messages name and `kb.current` compares. */
export function kbCurrentBuild(ctx: BuildContext, name: string): Snapshot | undefined {
  return currentBuild(name, ctx.home);
}

/** checkKb: the meta of the build `--kb` names. */
export function kbBuildMeta(ctx: BuildContext, name: string, build: Snapshot): KnowledgeMeta | undefined {
  return readMeta(name, ctx.home, build);
}
