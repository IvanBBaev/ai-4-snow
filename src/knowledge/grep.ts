// `kb grep`: a regex over one instance's current knowledge build, in JavaScript (no external
// grep, so it works the same on Windows). It never reads outside that build folder, prefixes
// every hit with the instance key and file, and stops at a cap (KNW-12, AGT-13). Each line is
// masked again by its columns' rules (STORED_RULES) before it is matched and printed, so a build
// made by an older version shows no less masked value and the pattern never sees one (B-250).
// The pattern sees the whole line; a hit over HIT_MAX code points is cut, with a pointer.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { maskColumn, type MaskContext, type MaskRule } from "../mask/index.js";
import { shownCondition } from "./persons.js";
import { escapeTsv, STORED_RULES, unescapeTsv, type Snapshot } from "./store.js";

export const DEFAULT_MAX_HITS = 50;
/** Code points of one hit before it is cut; with `--max 1` the one hit is printed whole. */
export const HIT_MAX = 2_000;

export interface GrepOptions {
  /** Dataset names (file names without .tsv) to search; all when empty. */
  in?: readonly string[];
  max?: number;
  /** The profile name the pointer of a cut hit names. */
  instance?: string;
  /** The instance's host, whose URLs keep their sys_ids (src/mask/text.ts). */
  host?: string;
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

/** One stored line with every column masked again by its kind; `rules` and `persons` (B-292) in the columns' order. */
function maskLine(line: string, rules: readonly MaskRule[], persons: ReadonlyArray<((value: string) => string) | undefined>, context: MaskContext): string {
  return line
    .split("\t")
    .map((cell, at) => {
      const value = unescapeTsv(cell);
      const secrets = maskColumn(rules[at] ?? "text", value, context);
      const masked = persons[at]?.(secrets) ?? secrets;
      return masked === value ? cell : escapeTsv(masked);
    })
    .join("\t");
}

export function grepKnowledge(build: Snapshot, key: string, pattern: RegExp, options: GrepOptions = {}): GrepResult {
  const available = datasets(build);
  const unknown = (options.in ?? []).filter((name) => !available.includes(name));
  if (unknown.length) throw new RangeError(`unknown dataset ${unknown.join(", ")}; available: ${available.join(", ")}`);
  const searched = options.in?.length ? available.filter((name) => options.in?.includes(name)) : available;
  const max = options.max ?? DEFAULT_MAX_HITS;
  const context: MaskContext = options.host === undefined ? {} : { host: options.host };
  const hits: string[] = [];
  let more = 0;
  for (const name of searched) {
    const lines = readFileSync(path.join(build.dir, `${name}.tsv`), "utf8").split("\n");
    const header = (lines[0] ?? "").split("\t");
    const rules = header.map((column) => STORED_RULES[name]?.[column] ?? "text");
    const persons = header.map((column) => (build.maskPersons ? shownCondition(name, column) : undefined));
    const id = header.indexOf("sys_id");
    // Line 1 is the header; numbers are file line numbers.
    for (let index = 1; index < lines.length; index++) {
      const stored = lines[index] ?? "";
      if (!stored) continue;
      const line = maskLine(stored, rules, persons, context);
      if (!pattern.test(line)) continue;
      if (hits.length >= max) {
        more++;
        continue;
      }
      const text = line.replace(/\t/g, " | ");
      const points = [...text];
      if (max === 1 || points.length <= HIT_MAX) {
        hits.push(`[${key}] ${name}.tsv:${index + 1}: ${text}`);
        continue;
      }
      const sysId = id >= 0 ? (line.split("\t")[id] ?? "") : "";
      const whole = /^[0-9a-f]{32}$/.test(sysId)
        ? `ai-4-snow kb grep "${sysId}" --in ${name} --max 1${options.instance ? ` -i ${options.instance}` : ""} prints it whole`
        : "narrow the pattern to this row and add --max 1 to print it whole";
      hits.push(`[${key}] ${name}.tsv:${index + 1}: ${points.slice(0, HIT_MAX).join("")}… [cut: ${points.length - HIT_MAX} more characters; ${whole}]`);
    }
  }
  return { hits, more, searched };
}
