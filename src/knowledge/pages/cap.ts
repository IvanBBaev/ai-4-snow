// The size cap of a build's page cache (B-442, R-09): the CLI's files in pages/ stay under a cap, the
// oldest pages dropped first. A file the CLI did not write is neither counted nor deleted: a page says in
// its front matter which page it is. Best effort by design: every page is a copy that renders again, so a
// cap that cannot be kept (a file in use, a read-only build) costs disk and never the read.

import { closeSync, lstatSync, readdirSync, readSync, unlinkSync, type Stats } from "node:fs";
import path from "node:path";
import { openRegular } from "../regular.js";
import { byCodePoint } from "../view.js";
import { isPageOf, MANIFEST_FILE, readManifest, storeManifest } from "./core.js";
import { TABLE_PARTS } from "./table.js";

/** The most a build's page cache keeps, in bytes: 64 MB (OD-55 I4-Q20; provisional until B-338, OD-73). */
export const PAGE_CACHE_MAX = 64 * 1024 * 1024;

/** The name of a page file, or of the temp file an interrupted write of a page or of the manifest left (writeFileAtomic). */
const CACHE_FILE = /\.(?:md|json)\.tmp-[0-9]+$|\.md$/;
const TEMP_FILE = /\.tmp-[0-9]+$/;
/** The start of a page that holds its first lines: a page id is at most PAGE_PATH_MAX characters. */
const HEAD_BYTES = 1024;
/** A temp file younger than this may be another process's write in progress. */
const TEMP_MIN_AGE_MS = 60_000;
/** Page ids are at most a few folders deep. */
const MAX_DEPTH = 8;
const TABLE_PART = new RegExp(`^(tables/.+?)\\.(?:${TABLE_PARTS.join("|")})(?:-[1-9][0-9]*)?$`);

interface CachedFile {
  file: string;
  /** Its path below pages/ without `.md`; a temp file's with its suffix. */
  id: string;
  stat: Stats;
}

/** Pages dropped together: a table's card and its parts, else one page. A cached card says which parts there are, so it never outlives one. */
interface PageGroup {
  key: string;
  /** When its newest file was written. */
  written: number;
  files: CachedFile[];
}

const statOf = (file: string): Stats | undefined => {
  try {
    return lstatSync(file);
  } catch {
    return undefined;
  }
};

/** The files below `dir` with a name of the cache's: no link is followed or listed. Whether one is the CLI's own, isOwn says. */
function cacheFiles(dir: string, prefix = "", depth = 0): CachedFile[] {
  if (depth > MAX_DEPTH || !statOf(dir)?.isDirectory()) return [];
  const found: CachedFile[] = [];
  for (const name of readdirSync(dir)) {
    const file = path.join(dir, name);
    const stat = statOf(file);
    if (stat?.isDirectory()) found.push(...cacheFiles(file, `${prefix}${name}/`, depth + 1));
    else if (stat?.isFile() && CACHE_FILE.test(name)) found.push({ file, id: `${prefix}${name}`.replace(/\.md$/, ""), stat });
  }
  return found;
}

/** Whether the CLI wrote `cached`: a page's front matter names the page it is, and an interrupted write leaves the start of one, or nothing. */
function isOwn({ file, id, stat }: CachedFile): boolean {
  const temp = TEMP_FILE.test(id);
  const page = id.replace(TEMP_FILE, "");
  if (temp && (page === MANIFEST_FILE || stat.size === 0)) return true;
  try {
    const fd = openRegular(file);
    try {
      const head = Buffer.alloc(HEAD_BYTES);
      return isPageOf(head.toString("utf8", 0, readSync(fd, head, 0, HEAD_BYTES, 0)), temp ? page.replace(/\.md$/, "") : page);
    } finally {
      closeSync(fd);
    }
  } catch {
    return false;
  }
}

/** Deletes `cached` unless it was written again since it was listed; whether it is gone. */
function drop({ file, stat }: CachedFile): boolean {
  const now = statOf(file);
  if (!now) return true;
  if (!now.isFile() || now.ino !== stat.ino || now.mtimeMs !== stat.mtimeMs) return false;
  try {
    unlinkSync(file);
    return true;
  } catch {
    return statOf(file) === undefined;
  }
}

/**
 * Keeps the page cache `dir` of build `buildId` at `max` bytes or less, its manifest included and a file the CLI
 * did not write left out: while it is over, the group of pages written longest ago is deleted, then the manifest
 * forgets what was deleted. Called after each write of the cache; never throws. Two processes at once are safe: a
 * file that is gone counts as deleted, a file written again meanwhile is kept, and an entry without its file
 * renders again.
 */
export function capPages(dir: string, buildId: string, max: number = PAGE_CACHE_MAX): void {
  try {
    const files = cacheFiles(dir);
    let total = files.reduce((sum, { stat }) => sum + stat.size, statOf(path.join(dir, MANIFEST_FILE))?.size ?? 0);
    if (total <= max) return;
    // A page the manifest names is read only before it is deleted: at the cap, each write would else read every page.
    const named = new Set(Object.values(readManifest(dir)?.pages ?? {}).map((entry) => entry.path));
    const groups = new Map<string, PageGroup>();
    for (const cached of files) {
      if (!named.has(`${cached.id}.md`) && !isOwn(cached)) {
        total -= cached.stat.size;
        continue;
      }
      if (TEMP_FILE.test(cached.file) && Date.now() - cached.stat.mtimeMs < TEMP_MIN_AGE_MS) continue;
      const key = TABLE_PART.exec(cached.id)?.[1] ?? cached.id;
      const group = groups.get(key) ?? { key, written: 0, files: [] };
      group.written = Math.max(group.written, cached.stat.mtimeMs);
      group.files.push(cached);
      groups.set(key, group);
    }
    if (total <= max) return;
    const dropped = new Set<string>();
    for (const group of [...groups.values()].sort((a, b) => a.written - b.written || byCodePoint(a.key, b.key))) {
      if (total <= max) break;
      // The card goes first: while it stays, its parts do.
      const files = group.files.sort((a, b) => a.id.length - b.id.length);
      for (const [at, cached] of files.entries()) {
        if (statOf(cached.file) && !isOwn(cached)) total -= cached.stat.size;
        else if (drop(cached)) {
          total -= cached.stat.size;
          dropped.add(group.key);
        } else if (at === 0) break;
      }
    }
    if (!dropped.size) return;
    // Read again right before it is replaced, so pages another process cached meanwhile stay.
    const manifest = readManifest(dir);
    if (manifest?.build_id !== buildId) return;
    const kept = Object.entries(manifest.pages).filter(([id]) => !dropped.has(TABLE_PART.exec(id)?.[1] ?? id));
    storeManifest(dir, { ...manifest, pages: Object.fromEntries(kept) });
  } catch {
    /* the pages stay until the next write of the cache */
  }
}
