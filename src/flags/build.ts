// Which knowledge build `run` and `check` read (B-919's flag file; FIX-033). resolveOnce resolves it
// once per command, with its meta, before the analyzer; the target, the analyzer, the run's domain,
// its warnings and its `kb` field all take that build, so a discover that publishes another one
// meanwhile changes none of them. With `run --kb` it is the build that was current when checkKb
// looked, also when `--kb` names one it replaced (B-330), and the run keeps it to its end (FIX-040).

import { closeSync, existsSync, lstatSync } from "node:fs";
import path from "node:path";
import type { UnreadKnowledge } from "../analyzer.js";
import { normalizeBaseUrl } from "../config.js";
import { assessStaleness, instanceKey, readLive } from "../knowledge/identity.js";
import { readLineage, type LineageEntry } from "../knowledge/lineage.js";
import { openRegular, readRegular } from "../knowledge/regular.js";
import {
  BUILD_ID,
  BUILDS_DIR,
  CURRENT_FILE,
  FORMAT_VERSION,
  knowledgeDir,
  listBuilds,
  readCurrent,
  readIdentity,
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
  /** What the pointer names and this command cannot use, or the pointer itself (FIX-318); unreadKnowledge says whether it counts. */
  unusable?: UnusableBuild;
  /** The warnings that name a build with files gone, or fields that cannot be read. */
  warnings: string[];
}

/** A build that cannot be used, by its id; without one, current.txt itself, which is there and names no build. */
export interface UnusableBuild extends UnreadKnowledge {
  id?: string;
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
  const root = knowledgeDir(name, ctx.home);
  const lost = lostBuild(root, known?.build.id);
  if (lost) warn(lost.id, `${lost.why}: ${known ? `the newest complete build, ${known.build.id}, was taken in its place` : NOT_CHECKED}`);
  if (known && !known.meta) warn(known.build.id, `cannot be used (its meta.json does not read, or another version of ai-4-snow wrote it): ${NOT_CHECKED}`);
  const gone = known ? missingFiles(known) : [];
  const unreadable = known !== undefined && !gone.includes("fields") && fileUnreadable(known, "fields");
  const fieldsUnread = unreadable || gone.includes("fields");
  if (known && (gone.length || unreadable)) {
    const why = [...(gone.length ? [`no ${gone.map((file) => `${file}.tsv`).join(", ")}`] : []), ...(unreadable ? ["fields.tsv cannot be read"] : [])];
    warn(known.build.id, `is not whole (${why.join("; ")}): ${effectOf(gone)}`);
  }
  const unusable = unusableBuild(root, known, lost);
  return { ...(known ? { known } : {}), gone, ...(fieldsUnread ? { fieldsUnread } : {}), ...(unusable ? { unusable } : {}), warnings };
}

/** The pointer that is there and names no build, else the build it names that cannot be used, or the one taken without a usable meta.json (FIX-318). */
function unusableBuild(root: string, known: CurrentKnowledge | undefined, lost: { id: string; why: string } | undefined): UnusableBuild | undefined {
  if (pointedBuild(root) === null) return { why: "its current.txt cannot be read" };
  if (lost) return { id: lost.id, why: `build ${lost.id} ${lost.why}` };
  return known && !known.meta ? unusableMeta(known.build) : undefined;
}

/** Why a build without a usable meta.json cannot be used. */
function unusableMeta({ id, dir }: Snapshot): UnusableBuild {
  const { format } = storedMeta(dir);
  if (typeof format === "number" && format > FORMAT_VERSION) return { id, why: `a newer version of ai-4-snow wrote build ${id}`, newer: true };
  return { id, why: `the meta.json of build ${id} cannot be used` };
}

/**
 * Why the instance's knowledge counts as unread, so that each write is WRITE-CODE (FIX-318); undefined where it is read,
 * was never built, or is another host's or instance's. `used` says whether the analyzer got the resolved build. The one
 * resolveOnce took in the place of the named one is read as any other. A build counts as another's only where something
 * shows it: its meta.json, its instance.json, its line in builds.jsonl.
 */
export function unreadKnowledge(ctx: BuildContext, name: string, host: string, resolved: ResolvedBuild, used: boolean): UnreadKnowledge | undefined {
  const { known, gone, unusable } = resolved;
  const unnamed = unusable !== undefined && unusable.id === undefined;
  const tables =
    known?.meta && (gone.includes("tables") ? "has no tables.tsv" : fileUnreadable(known, "tables") ? "has a tables.tsv that cannot be read" : undefined);
  if (used && !unnamed) return known && tables ? { why: `build ${known.build.id} ${tables}` } : undefined;
  const root = knowledgeDir(name, ctx.home);
  const lines = new Map(readLineage(root).map((line) => [line.id, line]));
  const foreign = (id: string): boolean => ofAnother(ctx, name, host, id, known, lines.get(id));
  if (unnamed) {
    // Which build it named is not known: it counts as another's only where every build ever published here is shown to be.
    const ids = [...listBuilds(root), ...lines.keys()];
    return ids.length && ids.every(foreign) ? undefined : unusable;
  }
  if (unusable?.id !== undefined && !foreign(unusable.id)) return unusable;
  // The named build is another's, or it is the one taken: the taken one, which is not in use, may be this instance's still.
  if (!known || foreign(known.build.id)) return undefined;
  return known.meta ? { why: `build ${known.build.id} ${tables ?? "cannot be read"}` } : unusableMeta(known.build);
}

/** Whether build `id` is shown to be of another host, or of another instance than the last run there met (analyzerKnowledge in cli/judge.ts drops it for the same). */
function ofAnother(
  { home }: BuildContext,
  name: string,
  host: string,
  id: string,
  known: CurrentKnowledge | undefined,
  line: LineageEntry | undefined,
): boolean {
  const root = knowledgeDir(name, home);
  const dir = known?.build.id === id ? known.build.dir : path.join(root, BUILDS_DIR, id);
  const meta: Record<string, unknown> = known?.build.id === id && known.meta ? { ...known.meta } : storedMeta(dir);
  const identity = readIdentity(name, home, { id, dir });
  const stored = text(meta.host);
  const key = identity?.key ?? (stored ? undefined : line?.key);
  try {
    if ((stored && sameHost(stored) !== host.toLowerCase()) || (key && key !== instanceKey(host))) return true;
  } catch {
    // A host without a key shows nothing.
    return false;
  }
  const own = isRecord(meta.identity) ? meta.identity : {};
  const taken = {
    buildId: id,
    host: stored ?? identity?.host ?? line?.host ?? host,
    discoveredAt: text(meta.discoveredAt) ?? line?.at ?? identity?.updated ?? "",
    platformBuild: "",
    identity: { instanceName: text(own.instanceName) ?? line?.instanceName ?? "", instanceId: text(own.instanceId) ?? line?.instanceId ?? "" },
  };
  const stale = assessStaleness({ meta: taken, identity, live: readLive(root), now: Date.now() });
  return stale !== false && stale.reason === "identity";
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined);

/** What a build's meta.json holds, whatever its format; empty when it does not read. */
function storedMeta(dir: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(readRegular(path.join(dir, "meta.json")));
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
}

/** A stored host in the profile's normal form; a host without a dot is compared as stored (FIX-245): discover stores the full host. */
export function sameHost(stored: string): string {
  try {
    return new URL(normalizeBaseUrl(stored, { customDomain: true })).host;
  } catch {
    return stored;
  }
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
 * True when its meta counts rows of `file` and its TSV, which is there, cannot be read (FIX-255, FIX-318): it does not open,
 * or is no regular file (openRegular never waits for a pipe). An index.db that still answers changes nothing.
 */
function fileUnreadable({ build, meta }: CurrentKnowledge, file: "fields" | "tables"): boolean {
  if (!((meta?.counts[file] ?? 0) > 0)) return false;
  try {
    closeSync(openRegular(path.join(build.dir, `${file}.tsv`)));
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
  if (!id || id === taken) return undefined;
  const dir = path.join(root, BUILDS_DIR, id);
  if (existsSync(path.join(dir, "meta.json")) || pointedBuild(root) !== id) return undefined;
  return { id, why: existsSync(dir) ? "has no meta.json" : "is gone" };
}

/** The build id in current.txt; undefined without that file, null when it is there but cannot be read or names no build. */
function pointedBuild(root: string): string | null | undefined {
  const file = path.join(root, CURRENT_FILE);
  try {
    const id = readRegular(file).trim();
    return BUILD_ID.test(id) ? id : null;
  } catch (error) {
    if ((error as { code?: unknown }).code !== "ENOENT") return null;
    // A link to nothing is there (FIX-318).
    return lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() ? null : undefined;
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
