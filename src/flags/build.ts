// Which knowledge build `run` and `check` read (B-919's flag file for FIX-033, Variant B): every
// resolution of the current build on their paths, moved here from src/cli.ts unchanged, one
// function per expression, called where the expression was. One change since (FIX-040): the
// three that read the `--kb` build after checkKb accepted it (runBuild, domainBuild and
// liveCheckedBuild) read it with findAcceptedBuild, so the run keeps that build to its end, while
// kbBuild, the entry check, stays the strict findBuild. Today `run` resolves the build in
// several of these; FIX-033 fills resolveOnce so that it resolves once. Until then it refuses.

import {
  currentBuild,
  findAcceptedBuild,
  findBuild,
  readCurrent,
  readMeta,
  type CurrentKnowledge,
  type KnowledgeMeta,
  type Snapshot,
} from "../knowledge/store.js";
import { notBuiltFlag } from "./not-built.js";

/** What these functions read of the CLI's Context: a structural subset, so this file never imports cli.ts. */
export interface BuildContext {
  /** The data folder, which holds the knowledge. */
  home: string;
}

/** What they read of `run --kb <build_id>`'s check (cli.ts's checkKb): the build it named, and that build's meta. */
export interface KbBuild {
  check: { checked: string };
  meta: KnowledgeMeta | undefined;
}

/**
 * `check -i <name>` (or the default instance): that instance's current build, if any. R-09 (OD-37):
 * check writes nothing outside `.ai4snow/`, so an old layout is read where it is, not moved.
 */
export function checkBuild(ctx: BuildContext, name: string | undefined): Snapshot | undefined {
  return name ? readCurrent(name, ctx.home, { migrate: false })?.build : undefined;
}

/** `run`: the build its target and the analyzer judge the script with: the --kb build checkKb accepted, kept for the whole run (FIX-040), else the current one. */
export function runBuild(ctx: BuildContext, name: string, kb: KbBuild | undefined): Snapshot | undefined {
  return kb ? findAcceptedBuild(name, kb.check.checked, ctx.home) : readCurrent(name, ctx.home)?.build;
}

/** `run`: the meta its domain and knowledge warnings read: the --kb build's, else the current build's. */
export function runBuildMeta(ctx: BuildContext, name: string, kb: KbBuild | undefined): KnowledgeMeta | undefined {
  return kb ? kb.meta : readMeta(name, ctx.home);
}

/** `run` and `probe` (knowledgeReport): the current build's meta; none means the knowledge is missing. */
export function currentMeta(ctx: BuildContext, name: string): KnowledgeMeta | undefined {
  return readMeta(name, ctx.home);
}

/** runDomain: the build whose domains name the run's session domain: the --kb build checkKb accepted (FIX-040), else the current one. */
export function domainBuild(ctx: BuildContext, name: string, kb: KbBuild | undefined): Snapshot | undefined {
  return kb ? findAcceptedBuild(name, kb.check.checked, ctx.home) : currentBuild(name, ctx.home);
}

/** markLive: the current build and its meta, which live.json and STALE.md describe. */
export function liveKnowledge(ctx: BuildContext, name: string): CurrentKnowledge | undefined {
  return readCurrent(name, ctx.home);
}

/** markLive: the --kb build checkKb accepted (FIX-040), judged by the run's live marker; undefined without --kb. */
export function liveCheckedBuild(ctx: BuildContext, name: string, kb: KbBuild | undefined): Snapshot | undefined {
  return kb ? findAcceptedBuild(name, kb.check.checked, ctx.home) : undefined;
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

/**
 * FIX-033 fills this: `run` and `check` resolve the current build once, before the analyzer, and
 * every step above (the target and the analyzer, the run's meta, runDomain, markLive, the --kb
 * check) takes that build with its meta, read once, instead of resolving another; a build whose
 * files are partly deleted is a warning that names it. Not called before FIX-033: until then it
 * refuses `not-built`.
 */
export function resolveOnce(_ctx: BuildContext, _name: string, _kb: KbBuild | undefined): CurrentKnowledge | undefined {
  return notBuiltFlag("FIX-033");
}
