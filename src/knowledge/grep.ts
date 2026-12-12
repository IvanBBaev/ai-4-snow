// `kb grep`: a regex over one instance's current knowledge build, in JavaScript (no external
// grep, so it works the same on Windows). It never reads outside that build folder, prefixes
// every hit with the instance key and file, and stops at a cap (KNW-12, AGT-13).

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Snapshot } from "./store.js";

export const DEFAULT_MAX_HITS = 50;
/** Longer lines are matched on their first part only, so a bad regex cannot stall on one line. */
const MAX_LINE = 4_000;

export interface GrepOptions {
  /** Dataset names (file names without .tsv) to search; all when empty. */
  in?: readonly string[];
  max?: number;
}

export interface GrepResult {
  hits: string[];
  /** Matches beyond the cap. */
  more: number;
  searched: string[];
}

/** The datasets (TSV files) of a build, sorted. */
export function datasets(build: Snapshot): string[] {
  return readdirSync(build.dir)
    .filter((file) => file.endsWith(".tsv"))
    .map((file) => file.slice(0, -".tsv".length))
    .sort();
}

export function grepKnowledge(build: Snapshot, key: string, pattern: RegExp, options: GrepOptions = {}): GrepResult {
  const available = datasets(build);
  const unknown = (options.in ?? []).filter((name) => !available.includes(name));
  if (unknown.length) throw new RangeError(`unknown dataset ${unknown.join(", ")}; available: ${available.join(", ")}`);
  const searched = options.in?.length ? available.filter((name) => options.in?.includes(name)) : available;
  const max = options.max ?? DEFAULT_MAX_HITS;
  const hits: string[] = [];
  let more = 0;
  for (const name of searched) {
    const lines = readFileSync(path.join(build.dir, `${name}.tsv`), "utf8").split("\n");
    // Line 1 is the header; numbers are file line numbers.
    for (let index = 1; index < lines.length; index++) {
      const line = lines[index] ?? "";
      if (!line || !pattern.test(line.slice(0, MAX_LINE))) continue;
      if (hits.length < max) hits.push(`[${key}] ${name}.tsv:${index + 1}: ${line.replace(/\t/g, " | ")}`);
      else more++;
    }
  }
  return { hits, more, searched };
}
