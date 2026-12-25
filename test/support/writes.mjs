// B-442: what a command wrote. A snapshot of folders before and after it, the changes between the two, and which
// of those changes a write class does not allow. Reads by lstat only: a link is recorded with its target, not followed.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import path from "node:path";
import { APPROVABLE_WRITES } from "../../build/write-class.js";

function describe(file) {
  const stat = lstatSync(file, { bigint: true });
  const entry = { kind: "other", ino: stat.ino, mode: stat.mode, mtime: stat.mtimeNs };
  if (stat.isSymbolicLink()) return { ...entry, kind: "link", content: readlinkSync(file) };
  if (stat.isDirectory()) return { ...entry, kind: "folder" };
  if (stat.isFile()) return { ...entry, kind: "file", content: createHash("sha256").update(readFileSync(file)).digest("hex") };
  return entry;
}

/** Every entry of `roots` ({ name: folder }), the folders themselves included, by "<name>/<relative path>". */
export function snapshot(roots) {
  const entries = new Map();
  const add = (key, file) => {
    const entry = describe(file);
    entries.set(key, entry);
    if (entry.kind === "folder") for (const name of readdirSync(file)) add(`${key}/${name}`, path.join(file, name));
  };
  for (const [name, folder] of Object.entries(roots)) add(name, folder);
  return entries;
}

const same = (a, b) => a.kind === b.kind && a.ino === b.ino && a.mode === b.mode && a.content === b.content && a.mtime === b.mtime;

/**
 * The paths created, changed or removed between two snapshots, sorted. A folder whose time alone moved is left out when a
 * listed entry of its own explains it; with none, something was created and removed there again, and the folder is listed.
 */
export function changes(before, after) {
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter((key) => {
    const [was, is] = [before.get(key), after.get(key)];
    return !was || !is || !same(was, is);
  });
  const parents = new Set(changed.filter((key) => !before.has(key) || !after.has(key) || before.get(key).ino !== after.get(key).ino).map(path.posix.dirname));
  return changed
    .filter((key) => {
      const [was, is] = [before.get(key), after.get(key)];
      const timeOnly = was && is && was.kind === "folder" && same({ ...was, mtime: 0n }, { ...is, mtime: 0n });
      return !(timeOnly && parents.has(key));
    })
    .sort();
}

/** The CLI's derived caches: the pages and the row indexes of one build. */
const CACHE = /^data\/knowledge\/[^/]+\/builds\/[^/]+\/(pages(\/.*)?|(fields|choices)\.idx\.json)$/;
/** What each class allows a changed path to be. `stop-event` names no file until a verb that stops a story is built (B-920). */
const ALLOWED = {
  none: () => false,
  ai4snow: (key) => /^cwd\/\.ai4snow(\/|$)/.test(key),
  cache: (key) => CACHE.test(key),
  "stop-event": () => false,
  other: () => true,
};

/** The changed paths that `writeClass` does not allow. */
export const outsideClass = (writeClass, changed) => changed.filter((key) => !ALLOWED[writeClass](key));

const NARROW = Object.keys(ALLOWED).filter((writeClass) => writeClass !== "other");
/**
 * What is wrong with a row's class, given the changes each of its cases made (R-09, B-442). `row` is { name, writeClass,
 * requests, approved }; `cases` one list of changed paths per case that ran.
 */
export function classProblems(row, cases) {
  if (!Object.hasOwn(ALLOWED, row.writeClass)) return [`${row.name}: no write class`];
  const problems = [];
  if (row.approved && (!APPROVABLE_WRITES.includes(row.writeClass) || row.requests)) problems.push(`${row.name}: a recipe approves what R-09 does not`);
  if (!cases?.length) return [...problems, `${row.name}: no case`];
  const changed = [...new Set(cases.flat())];
  for (const key of outsideClass(row.writeClass, changed)) problems.push(`${row.name}: ${row.writeClass} does not allow ${key}`);
  // A class wider than what the cases show: the row, or its cases, are wrong. A command that sends requests writes what
  // its answer brings, which an offline case cannot show.
  const tooWide = row.writeClass === "other" ? !row.requests && NARROW.some((c) => outsideClass(c, changed).length === 0) : changed.length === 0;
  if (row.writeClass !== "none" && tooWide) problems.push(`${row.name}: no case needs ${row.writeClass}`);
  return problems;
}
