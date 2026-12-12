// Safe, deterministic names for knowledge pages (reviews/08 §2.4, N1–N10). Distinct from
// src/paths.ts, which resolves the config and data folders (B-104).
//
// Every name produced here is ASCII `[a-z0-9._-]`, at most 100 characters per segment, never a
// Windows device name, and never differs from another name only by case. Paths are relative,
// use `/`, and stay within the N7 budget below the pages folder. There are no symlinks (N8):
// pointers are files (current.txt).

import { createHash } from "node:crypto";

/** N6: the longest file or folder name. */
export const SEGMENT_MAX = 100;
/** N7: the longest relative path below the pages folder. */
export const PAGE_PATH_MAX = 120;
/** N2: the longest table or field name the platform allows. */
export const IDENTIFIER_MAX = 80;
/** N6: a longer slug keeps this many characters, then `--<hash12>`. */
const SLUG_HEAD = 80;
const HASH12 = 12;
/** The default slug cap: head + `--` + hash12 (N6). */
export const SLUG_MAX = SLUG_HEAD + 2 + HASH12;
/** N10: the part files a page may have. */
export const PARTS = ["fields", "children", "refs-in", "logic", "choices", "tables"] as const;
export type Part = (typeof PARTS)[number];

const EXT = ".md";
/** N4: Windows device names, compared case-insensitively with the part before the first dot. */
const DEVICE_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
const SAFE_SEGMENT = /^[a-z0-9._-]+$/;
/** N2: platform identifiers (table, field and scope names). */
const IDENTIFIER = /^[a-z0-9_]+$/;
const SYS_ID = /^[0-9a-f]{32}$/;

const hash12 = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, HASH12);
const trimEdges = (text: string): string => text.replace(/^[-._]+|[-._]+$/g, "");

/** N4: true when `name` (a file or folder name) is a Windows device name, whatever follows its first dot. */
export function isDeviceName(name: string): boolean {
  return DEVICE_NAME.test(name.split(".")[0] ?? "");
}

/** N4: a device name gets a leading `_` (`con.md` → `_con.md`). */
export function avoidDeviceName(name: string): string {
  return isDeviceName(name) ? `_${name}` : name;
}

/**
 * N1 + N6: a slug of free text. Accents are dropped, everything outside `[a-z0-9._-]` becomes
 * `-`, runs of `-` collapse (so a slug never contains `--`, the N3 separator), and leading and
 * trailing `-._` go. A slug longer than `max` keeps its head and gets `--<hash12>` of the text.
 * Empty input gives "unnamed"; a device name gets a leading `_` (N4).
 */
export function slug(text: string, max: number = SLUG_MAX): string {
  if (max < HASH12 + 8) throw new Error(`slug cap ${max} is too small`);
  let out = trimEdges(
    text
      .toLowerCase()
      .normalize("NFKD")
      .replace(/\p{M}+/gu, "")
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/-{2,}/g, "-"),
  );
  out = avoidDeviceName(out || "unnamed");
  // The head keeps the part before its first dot, so the device-name check still holds.
  if (out.length > max) out = `${out.slice(0, max - HASH12 - 2).replace(/[-._]+$/, "")}--${hash12(text)}`;
  return out;
}

/** True when `segment` is a safe file or folder name (N1, N4, N6). */
export function isSafeSegment(segment: string): boolean {
  return (
    segment.length > 0 &&
    segment.length <= SEGMENT_MAX &&
    SAFE_SEGMENT.test(segment) &&
    !/^[.-]|[.-]$/.test(segment) &&
    !isDeviceName(segment)
  );
}

/**
 * N2: a platform identifier (table, field or scope name), used verbatim after validation;
 * a device name gets a leading `_` (N4). Throws on anything else: callers pass platform names
 * only, so a failure is a generator bug.
 */
export function identifierName(name: string): string {
  if (!IDENTIFIER.test(name) || name.length > IDENTIFIER_MAX) throw new Error(`"${name}" is not a platform identifier ([a-z0-9_], at most ${IDENTIFIER_MAX} characters)`);
  return avoidDeviceName(name);
}

/**
 * N3: the stem of a free-text-named object, `<slug>--<first 12 hex of its sys_id>` (the full
 * sys_id with `full`). The slug is capped so that `<stem>.md` fits a segment.
 */
export function objectName(name: string, sysId: string, full = false): string {
  const id = sysId.toLowerCase();
  if (!SYS_ID.test(id)) throw new Error(`"${sysId}" is not a sys_id`);
  const suffix = full ? id : id.slice(0, HASH12);
  return `${slug(name, SEGMENT_MAX - EXT.length - 2 - suffix.length)}--${suffix}`;
}

/**
 * N3: stems for a set of objects in one folder, by sys_id. When two stems would collide
 * (case-folded), every object in the clash falls back to its full 32-character sys_id.
 */
export function objectNames(objects: ReadonlyArray<{ name: string; sysId: string }>): Map<string, string> {
  const short = objects.map((o) => objectName(o.name, o.sysId));
  const seen = new Map<string, number>();
  for (const stem of short) seen.set(stem, (seen.get(stem) ?? 0) + 1);
  const out = new Map<string, string>();
  objects.forEach((o, i) => {
    const stem = short[i] ?? "";
    out.set(o.sysId.toLowerCase(), (seen.get(stem) ?? 0) > 1 ? objectName(o.name, o.sysId, true) : stem);
  });
  return out;
}

/** N10: `<base>.md`, or the part file `<base>.<part>[-<n>].md` (`n` ≥ 2; part 1 has no number). */
export function pageFileName(base: string, part?: Part, n = 1): string {
  if (!Number.isInteger(n) || n < 1) throw new Error(`part number ${n} is not a whole number from 1`);
  if (part === undefined) {
    if (n !== 1) throw new Error("a part number needs a part");
    return `${base}${EXT}`;
  }
  if (!PARTS.includes(part)) throw new Error(`unknown part "${part}"`);
  return `${base}.${part}${n > 1 ? `-${n}` : ""}${EXT}`;
}

/** N7: throws when the relative page path is longer than the budget (a generator bug). */
export function assertPathBudget(relative: string, max: number = PAGE_PATH_MAX): void {
  if (relative.length > max) throw new Error(`page path "${relative}" is ${relative.length} characters, over the ${max}-character budget`);
}

/**
 * A relative page path (`tables/incident.md`) checked against N1, N4, N6 and N7: `/` only,
 * no `.` or `..`, every segment safe. Throws on a violation (a generator bug).
 */
export function pagePath(...segments: string[]): string {
  const parts = segments.flatMap((s) => s.split("/"));
  for (const segment of parts) if (!isSafeSegment(segment)) throw new Error(`unsafe page path segment "${segment}"`);
  const relative = parts.join("/");
  assertPathBudget(relative);
  return relative;
}

/**
 * N5: the names written per folder, case-folded. A second file with the same name, or a name
 * that differs from another only by case, is a generator bug and throws.
 */
export class PathRegistry {
  private readonly byFolder = new Map<string, Map<string, { name: string; file: boolean }>>();

  /** Records the file `relative` (a `/` path) and the folders on its way. */
  claim(relative: string): void {
    const parts = relative.split("/");
    parts.forEach((name, i) => {
      const folder = parts.slice(0, i).join("/").toLowerCase();
      let names = this.byFolder.get(folder);
      if (!names) this.byFolder.set(folder, (names = new Map()));
      const file = i === parts.length - 1;
      const prior = names.get(name.toLowerCase());
      if (prior && (file || prior.file || prior.name !== name)) {
        throw new Error(`page path "${relative}" collides with "${[...parts.slice(0, i), prior.name].join("/")}"`);
      }
      names.set(name.toLowerCase(), { name, file });
    });
  }
}
