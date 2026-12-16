// `run --kb <build_id>` with a build that is not the current one (B-330): whether it was a build of the instance that the
// current knowledge describes, and what changed since. The identity decides (the instance key, instance_name and
// instance_id), not the profile's name: a build that another profile made of the same instance counts, and one that this
// profile made before a clone, a reset or a change of host does not.

import { readdirSync } from "node:fs";
import path from "node:path";
import { dataHome } from "../config.js";
import { changesSince, lineageEntry, readLineage, sameInstance, type ChangedSince, type LineageEntry } from "./lineage.js";
import { BUILD_ID, findAcceptedBuild, knowledgeDir, readMeta, type CurrentKnowledge } from "./store.js";

export interface ReplacedBuild {
  /** The build is of the instance the current one describes, as far as both tell. */
  same: boolean;
  /** The profile whose knowledge knows the build. */
  owner: string;
  /** The host it was taken from, and the masking version that masked it; undefined when neither its line nor its meta.json reads. */
  host?: string;
  masking?: number;
  /** Only when `same`. */
  changed: ChangedSince;
}

/** The build's line, or while it has none what its meta.json says; "unreadable" for a build that is there and says nothing. */
function entryOf(instance: string, id: string, home: string): LineageEntry | "unreadable" | undefined {
  const line = readLineage(knowledgeDir(instance, home)).find((entry) => entry.id === id);
  if (line) return line;
  const build = findAcceptedBuild(instance, id, home);
  if (!build) return undefined;
  const meta = readMeta(instance, home, build);
  return meta ? lineageEntry(meta, id) : "unreadable";
}

/** The profiles with knowledge, `first` before the others. */
function roots(first: string, home: string): string[] {
  try {
    const names = readdirSync(path.join(home, "knowledge")).sort();
    return [first, ...names.filter((name) => name !== first)];
  } catch {
    return [first];
  }
}

/**
 * What is known of build `id` beside the instance's current build; undefined when no knowledge here ever held it. Without
 * a current build whose meta.json reads, nothing shows that it is of this instance.
 */
export function replacedBuild(instance: string, id: string, current: CurrentKnowledge | undefined, home: string = dataHome()): ReplacedBuild | undefined {
  if (!BUILD_ID.test(id)) return undefined;
  const now = current?.meta && lineageEntry(current.meta, current.build.id);
  let other: ReplacedBuild | undefined;
  for (const owner of roots(instance, home)) {
    const entry = entryOf(owner, id, home);
    if (entry === undefined) continue;
    if (entry === "unreadable") {
      other ??= { same: false, owner, changed: "unknown" };
      continue;
    }
    const { host, masking } = entry;
    if (!now || !sameInstance(entry, now)) {
      other ??= { same: false, owner, host, masking, changed: "unknown" };
      continue;
    }
    const changed = changesSince(readLineage(knowledgeDir(instance, home)), entry, now);
    return { same: true, owner, host, masking, changed };
  }
  return other;
}

const NAMES_SHOWN = 20;

function listed(what: string, names: readonly string[], more: boolean): string | undefined {
  if (!names.length) return undefined;
  const left = names.length - NAMES_SHOWN;
  const rest = left > 0 ? ` and ${more ? "at least " : ""}${left} more` : more ? " and more" : "";
  return `${what} ${names.slice(0, NAMES_SHOWN).join(", ")}${rest}`;
}

/** The warning of a run whose `--kb` build is not the current one. Every name in it is a plain identifier (TABLE_NAME). */
export function replacedWarning(instance: string, id: string, current: string, changed: ChangedSince): string {
  const start = `knowledge build ${id} is no longer the current one of "${instance}"; the run goes by the current build, ${current}`;
  if (changed === false) return `${start}, which holds the same rows (unchanged)`;
  if (changed === "unknown") return `${start}. What changed since is not known: re-read the knowledge before relying on it`;
  const { datasets, tables, moreTables = false } = changed;
  const what = [listed("the tables", tables, moreTables), listed("the datasets", datasets, false)].filter(Boolean).join("; ");
  if (!what) return `${start}. It holds the same rows, but it was read in another way: a dataset was skipped, or its query changed`;
  // `changed` names the table that defines a field, not the ones that inherit it.
  return `${start}. Changed since: ${what}. Re-read them${tables.length ? ", or a table that extends one of them," : ""} before relying on it`;
}
