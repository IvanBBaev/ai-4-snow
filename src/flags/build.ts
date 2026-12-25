// Which knowledge build `run` and `check` read (B-919's flag file; FIX-033). resolveOnce resolves it
// once per command, with its meta, before the analyzer; the target, the analyzer, the run's domain,
// its warnings and its `kb` field all take that build, so a discover that publishes another one
// meanwhile changes none of them. With `run --kb` it is the build that was current when checkKb
// looked, also when `--kb` names one it replaced (B-330), and the run keeps it to its end (FIX-040).

import { closeSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { openRegular } from "../knowledge/row-index.js";
import {
  BUILD_ID,
  BUILDS_DIR,
  CURRENT_FILE,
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

/** What they read of `run --kb <build_id>`'s check (commands/run.ts's checkKb): the current build, and that build's meta. */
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
  /** Its meta counts field rows, and its fields.tsv is gone or cannot be read (FIX-255). */
  fieldsUnread?: true;
  /** The warnings that name a build with files gone, or fields that cannot be read. */
  warnings: string[];
}

/**
 * `run` and `check` (FIX-033): the build this command reads, resolved once, before the analyzer:
 * the one checkKb took with `--kb`, else the instance's current one. R-09 (OD-37): check writes
 * nothing outside `.ai4snow/`, so with `migrate: false` an old layout is read where it is, not moved.
 */
export function resolveOnce(ctx: BuildContext, name: string | undefined, kb: KbBuild | undefined, options: { migrate?: boolean } = {}): ResolvedBuild {
  if (!name) return { gone: [], warnings: [] };
  const known = kb ? { build: kb.build, meta: kb.meta } : readCurrent(name, ctx.home, options);
  const warnings: string[] = [];
  const warn = (id: string, text: string): void => void warnings.push(`knowledge build ${id} of instance "${name}" ${text}. ${rebuildAdvice(name)}`);
  // The build current.txt names lost its meta.json: the store took the newest complete one instead, if any.
  const lost = lostBuild(knowledgeDir(name, ctx.home), known?.build.id);
  if (lost) warn(lost.id, `${lost.why}: ${known ? `the newest complete build, ${known.build.id}, was taken in its place` : NOT_CHECKED}`);
  if (known && !known.meta) warn(known.build.id, `cannot be used (its meta.json does not read, or another version of ai-4-snow wrote it): ${NOT_CHECKED}`);
  const gone = known ? missingFiles(known) : [];
  const unreadable = known !== undefined && !gone.includes("fields") && fieldsUnreadable(known);
  const fieldsUnread = unreadable || gone.includes("fields");
  if (known && (gone.length || unreadable)) {
    const why = [...(gone.length ? [`no ${gone.map((file) => `${file}.tsv`).join(", ")}`] : []), ...(unreadable ? ["fields.tsv cannot be read"] : [])];
    warn(known.build.id, `is not whole (${why.join("; ")}): ${effectOf(gone)}`);
  }
  return { ...(known ? { known } : {}), gone, ...(fieldsUnread ? { fieldsUnread } : {}), warnings };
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

/**
 * True when its meta counts field rows and its fields.tsv, which is there, cannot be read (FIX-255): it does not open, or
 * is no regular file (openRegular never waits for a pipe). An index.db that still answers changes nothing.
 */
function fieldsUnreadable({ build, meta }: CurrentKnowledge): boolean {
  if (!((meta?.counts.fields ?? 0) > 0)) return false;
  try {
    closeSync(openRegular(path.join(build.dir, "fields.tsv")));
    return false;
  } catch {
    return true;
  }
}

/** What a build without these files does to the verdict (judgeWith and judgeTarget in cli/judge.ts). */
function effectOf(gone: readonly string[]): string {
  const skipped = "the checks that need it were skipped";
  return gone.includes("tables") ? `${skipped} for a script that reads; a write may be refused for a table that exists` : skipped;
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

/**
 * checkKb: the instance's current build with its meta, read together: the one a run with `--kb` goes against and
 * `kb.current` compares, also when `--kb` names a build that it replaced (B-330).
 */
export function kbCurrent(ctx: BuildContext, name: string): CurrentKnowledge | undefined {
  return readCurrent(name, ctx.home);
}
