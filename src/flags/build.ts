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
  /** The build the target and the knowledge rules judge the script with; absent when there is none, or files they need are gone. */
  rules?: Snapshot;
  /** The warning that names a build whose files are partly deleted. */
  damage?: string;
}

/**
 * `run` and `check` (FIX-033): the build this command reads, resolved once, before the analyzer:
 * the `--kb` build checkKb accepted, else the instance's current one. R-09 (OD-37): check writes
 * nothing outside `.ai4snow/`, so with `migrate: false` an old layout is read where it is, not moved.
 */
export function resolveOnce(ctx: BuildContext, name: string | undefined, kb: KbBuild | undefined, options: { migrate?: boolean } = {}): ResolvedBuild {
  if (!name) return {};
  const root = knowledgeDir(name, ctx.home);
  const known = kb ? { build: kb.build, meta: kb.meta } : readCurrent(name, ctx.home, options);
  const partly = (id: string, gone: string, effect: string): string =>
    `knowledge build ${id} of instance "${name}" is partly deleted or damaged (${gone}): ${effect}. Ask the user whether to rebuild it: ai-4-snow discover -i ${name}`;
  if (known) {
    const gone = missingFiles(known);
    if (gone) return { known, damage: partly(known.build.id, gone, NOT_CHECKED) };
  }
  // The build current.txt names lost its meta.json: the store reads the newest complete one instead, if any.
  const named = kb ? undefined : pointedBuild(root);
  const lost = named !== undefined && named !== known?.build.id && !existsSync(path.join(root, BUILDS_DIR, named, "meta.json"));
  const damage = lost ? { damage: partly(named, "no meta.json", known ? `build ${known.build.id} was used in its place` : NOT_CHECKED) } : {};
  return { ...(known ? { known, rules: known.build } : {}), ...damage };
}

/** What a warning says of a script that the knowledge rules did not judge. */
export const NOT_CHECKED = "the script was not checked against the instance's knowledge";

/** The files the target and the knowledge rules read (src/knowledge/schema.ts); without one, its rows read as none. */
const RULE_FILES = ["tables", "fields", "choices", "scopes", "script_includes"];

/** What the rules need and the build no longer has, by its meta's row counts; undefined when all is there. */
function missingFiles({ build, meta }: CurrentKnowledge): string | undefined {
  if (!meta) return "its meta.json is missing or not usable";
  const gone = RULE_FILES.filter((file) => (meta.counts[file] ?? 0) > 0 && !existsSync(path.join(build.dir, `${file}.tsv`)));
  return gone.length ? `no ${gone.map((file) => `${file}.tsv`).join(", ")}` : undefined;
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
