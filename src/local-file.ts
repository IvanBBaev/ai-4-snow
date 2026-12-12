// One guard for the local files a command line names (B-251): the script of `run` and `check`,
// and every `run --file`. Agent harnesses may run `check` without asking, and what the CLI reads
// comes back in findings or is posted to the instance, so a path alone must never make the CLI
// read a credential. Refused, whatever the path's spelling, case or links:
//   - a path with a `..` segment, as given (OD-37): a harness rule that approves
//     `check .ai4snow/…` approves only that folder;
//   - ai-4-snow's own folders: config, data and the old single folder, as the environment
//     resolves them and at their defaults (paths.ts: AI4SNOW_HOME, AI4SNOW_CONFIG,
//     AI4SNOW_DATA, XDG_*, LOCALAPPDATA), the files the instance profiles link to, and every
//     absolute path an AI4SNOW_* variable holds;
//   - ~/.ssh and ~/.aws, for the home of the environment and of the account;
//   - secret files by name: .env*, *.env, *.pem, *.key, .netrc (_netrc), .git-credentials, .npmrc;
//   - anything but a regular file (a device, a pipe, /dev/fd, /proc);
//   - a file with other hard links: any of its names may be a secret file's;
//   - below a `.ai4snow` folder: a path that leaves it through a link, or a linked folder.
// A file let through says whether it is in the working folder's `.ai4snow` folder: only such a
// file's lines may be shown (OD-37; the CLI prints findings of any other file without them).
// Every path is resolved by the one native resolver (realpath(3); GetFinalPathNameByHandle on
// Windows, which also lengthens 8.3 short names) and compared NFC-normalised and
// case-insensitively; every folder above the file is also compared by device and inode (bind
// mounts, firmlinks). On Windows before libuv 1.51 (Node 22.13 has 1.49) a stat by path reports
// no usable device, so there the path's own stat is matched to the opened file by inode only.
// The file is opened without following a link in its last name and without waiting on a pipe
// where the platform has those flags (not on Windows); the checks run on that descriptor's file
// (a regular file with one name, counted at the open, at the path's re-check and before the
// read, which the path still names with no link in it: the path's own stat and a second open of
// it are that file), and that descriptor is what is read. Like the analyzer this is an accident
// guard: a same-user process can still copy a secret somewhere else first, or race the checks
// by swapping a folder above the file (on Windows before libuv 1.51 also the file, for a link to
// a file with the same id on another volume).

import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync, statSync, type BigIntStats } from "node:fs";
import { homedir, userInfo } from "node:os";
import path from "node:path";
import { resolvePaths, type Env } from "./paths.js";

/**
 * A file the guard refuses; `reason` says why and never shows anything the file holds. `hint` is
 * set where the way out is not the general one (pass a file of your own).
 */
export class RefusedFileError extends Error {
  constructor(
    readonly reason: string,
    readonly hint?: string,
  ) {
    super(reason);
    this.name = "RefusedFileError";
  }
}

const SCRATCH_HINT = "write the script as a plain file inside the .ai4snow folder, with no links in its path";
const PARENT_HINT = "name the file without ..: a path from the working folder down, or an absolute one";
const STDIN_HINT = "pass a script file, or - to read the script from stdin";
const COPY_HINT = "pass a plain copy of your own file instead: a file with other hard links may be another name of a secret file";

/** The file-system calls the guard makes: node:fs, or a test's stand-in for another platform. */
export interface GuardFs {
  /** A stat by path reports the device as fstat does (not on Windows before libuv 1.51). */
  pathDevice: boolean;
  /** The native resolver: links, `..`, case and short names resolved. Throws like realpath. */
  realpath(file: string): string;
  stat(file: string): BigIntStats;
  lstat(file: string): BigIntStats;
  open(file: string, flags: number): number;
  fstat(fd: number): BigIntStats;
  read(fd: number): Buffer;
  close(fd: number): void;
  readdir(dir: string): string[];
}

/**
 * libuv before 1.51 declares FILE_STAT_BASIC_INFORMATION with the volume serial and the 128-bit
 * file id swapped, so on Windows a stat by path reports the file id's upper half (0 on NTFS) as
 * its device ("win: fix the inconsistency in volume serial number", libuv 1.51).
 */
function uvBefore151(version = process.versions.uv ?? ""): boolean {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  return major < 1 || (major === 1 && minor < 51);
}

export const NODE_GUARD_FS: GuardFs = {
  pathDevice: !(process.platform === "win32" && uvBefore151()),
  realpath: (file) => realpathSync.native(file),
  stat: (file) => statSync(file, { bigint: true }),
  lstat: (file) => lstatSync(file, { bigint: true }),
  open: (file, flags) => openSync(file, flags),
  fstat: (fd) => fstatSync(fd, { bigint: true }),
  read: (fd) => readFileSync(fd),
  close: (fd) => closeSync(fd),
  readdir: (dir) => readdirSync(dir),
};

export interface FileGuardOptions {
  env: Env;
  platform: NodeJS.Platform;
  /** The working folder: a relative path starts there, and its `.ai4snow` folder is the scratch folder. Defaults to process.cwd(). */
  cwd?: string;
  /** Defaults to NODE_GUARD_FS. */
  fs?: GuardFs;
}

/** A file the guard let through. */
export interface LocalFile {
  bytes: Buffer;
  /** It is in the working folder's `.ai4snow` folder (OD-37): its lines may be shown. */
  scratch: boolean;
}

/** The agents' scratch folder (SKILL.md); recipes approve `check` only below it. */
const SCRATCH = ".ai4snow";

/** File names that hold credentials wherever they are, compared in lower case. */
const SECRET_NAME = /^\.env|\.env$|\.(pem|key)$|^[._]netrc$|^\.git-credentials$|^\.npmrc$/;

interface Candidate {
  /** Why a file inside it is refused. */
  inside: string;
  at: string;
}

interface Root extends Candidate {
  real: string;
  /** Folded realpath and folded lexical path, for the comparisons. */
  key: string;
  lexical: string;
  stat: BigIntStats;
}

const fold = (file: string): string => file.normalize("NFC").toLowerCase();

/** True when `child` is `parent` or below it; both are folded absolute paths. */
function isInside(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function tryRealpath(io: GuardFs, file: string): string | undefined {
  try {
    return io.realpath(file);
  } catch {
    return undefined;
  }
}

function tryStat(io: GuardFs, file: string, follow = true): BigIntStats | undefined {
  try {
    return follow ? io.stat(file) : io.lstat(file);
  } catch {
    return undefined;
  }
}

/**
 * The low 32 bits of the device: the volume serial fstat reports on Windows, and what a stat by
 * path reports since libuv 1.51 (an older libuv built with the SDK's own declaration reports the
 * 64-bit serial). The same on every platform: a device number that differs only above bit 31
 * is another volume in theory only.
 */
const volumeOf = (stat: BigIntStats): bigint => stat.dev & 0xffffffffn;

/** Device and inode; undefined where the file system reports no inode (0). */
function idOf(stat: BigIntStats): string | undefined {
  return stat.ino === 0n ? undefined : `${volumeOf(stat)}:${stat.ino}`;
}

/** The same file by two descriptors' stats, or two paths': same inode, same volume. */
const sameFile = (a: BigIntStats, b: BigIntStats): boolean => a.ino === b.ino && volumeOf(a) === volumeOf(b);

/** `named`, a stat by path, is the descriptor's file `opened`: by inode alone where a stat by path has no usable device. */
const namesOpened = (io: GuardFs, named: BigIntStats, opened: BigIntStats): boolean => (io.pathDevice ? sameFile(named, opened) : named.ino === opened.ino);

function secretName(name: string): string | undefined {
  const lower = name.normalize("NFC").toLowerCase();
  // Windows ignores trailing dots and spaces, and opens `name:stream` as a stream of `name`.
  const forms = [lower, lower.replace(/[. ]+$/, ""), (lower.split(":")[0] ?? "").replace(/[. ]+$/, "")];
  return forms.some((form) => form !== "" && SECRET_NAME.test(form)) ? name : undefined;
}

/** The home folders to protect: the environment's and the account's, which a variable cannot move. */
function homes(env: Env): string[] {
  const found = [env.HOME, env.USERPROFILE, homedir()];
  try {
    found.push(userInfo().homedir);
  } catch {
    // No account entry (some containers): the other homes stand.
  }
  return [...new Set(found.filter((home): home is string => Boolean(home)))];
}

function candidates({ env, platform }: FileGuardOptions): Candidate[] {
  const out: Candidate[] = [];
  const own = (label: string, at: string): void => {
    out.push({ inside: `it is in ${label}`, at });
  };
  const defaults = Object.fromEntries(Object.entries(env).filter(([name]) => !/^AI4SNOW_(HOME|CONFIG|DATA)$/i.test(name)));
  const users = homes(env);
  for (const home of users) {
    for (const system of new Set([platform, process.platform])) {
      for (const vars of [env, defaults, {}]) {
        const folders = resolvePaths({ env: vars, platform: system, homedir: home });
        own("ai-4-snow's config folder", folders.configDir);
        own("ai-4-snow's data folder", folders.dataDir);
        own("ai-4-snow's old config folder", folders.legacyDir);
      }
    }
  }
  for (const home of users) {
    own("~/.ssh", path.join(home, ".ssh"));
    own("~/.aws", path.join(home, ".aws"));
  }
  for (const [name, value] of Object.entries(env)) {
    const at = value?.trim();
    if (/^AI4SNOW_/i.test(name) && at && path.isAbsolute(at)) own(`the path set in ${name}`, at);
  }
  return out;
}

function resolveRoots(io: GuardFs, list: readonly Candidate[]): Root[] {
  const roots: Root[] = [];
  const seen = new Set<string>();
  for (const candidate of list) {
    const lexical = path.resolve(candidate.at);
    const real = tryRealpath(io, lexical);
    const stat = real === undefined ? undefined : tryStat(io, real);
    if (real === undefined || !stat || seen.has(fold(real))) continue;
    seen.add(fold(real));
    roots.push({ ...candidate, real, key: fold(real), lexical: fold(lexical), stat });
  }
  return roots;
}

/** Instance profiles that link out of the config folder: the files they point to are profiles too. */
function profileTargets(io: GuardFs, roots: readonly Root[]): Candidate[] {
  const out: Candidate[] = [];
  for (const root of roots) {
    if (!root.stat.isDirectory()) continue;
    let names: string[];
    try {
      names = io.readdir(path.join(root.real, "instances"));
    } catch {
      continue;
    }
    for (const name of names) {
      const real = tryRealpath(io, path.join(root.real, "instances", name));
      if (real !== undefined && !isInside(fold(real), root.key)) out.push({ inside: "it is an instance profile", at: real });
    }
  }
  return out;
}

function protectedRoots(io: GuardFs, options: FileGuardOptions): Root[] {
  const roots = resolveRoots(io, candidates(options));
  return [...roots, ...resolveRoots(io, profileTargets(io, roots)).filter((target) => !roots.some((root) => root.key === target.key))];
}

/**
 * The root that the file (`named`, its path's stat) or one of the folders above it is, by
 * device and inode: bind mounts, firmlinks, other spellings of a protected folder.
 */
function rootAbove(io: GuardFs, file: string, named: BigIntStats, roots: readonly Root[]): Root | undefined {
  const byId = new Map<string, Root>();
  for (const root of roots) {
    const id = idOf(root.stat);
    if (id !== undefined && !byId.has(id)) byId.set(id, root);
  }
  const own = byId.get(idOf(named) ?? "");
  if (own) return own;
  for (let at = path.dirname(file); ;) {
    const stat = tryStat(io, at);
    const root = stat && byId.get(idOf(stat) ?? "");
    if (root) return root;
    const up = path.dirname(at);
    if (up === at) return undefined;
    at = up;
  }
}

const segments = (source: string): string[] => source.split(process.platform === "win32" ? /[\\/]/ : /\//);

/**
 * A `..` segment in the path as given. On Windows also after a drive letter (`C:..\x`) and `..`
 * followed by dots or spaces, which Windows may trim.
 */
function hasParent(source: string): boolean {
  if (process.platform !== "win32") return segments(source).includes("..");
  return segments(source.replace(/^[a-z]:/i, "")).some((part) => /^\.\.[. ]*$/.test(part));
}

/** The `.ai4snow` folder the path names (its first such segment), resolved; undefined when none. */
function scratchFolder(source: string, cwd: string): string | undefined {
  const parts = segments(source);
  const at = parts.findIndex((part) => part.toLowerCase() === SCRATCH);
  return at === -1 ? undefined : path.resolve(cwd, parts.slice(0, at + 1).join(path.sep));
}

/** A path that names a `.ai4snow` folder (with no `..`, so it stays below it as written) must stay there after links. */
function checkScratch(io: GuardFs, source: string, cwd: string, real: string): void {
  const folder = scratchFolder(source, cwd);
  if (folder === undefined) return;
  if (!tryStat(io, folder, false)?.isDirectory()) throw new RefusedFileError(`the ${SCRATCH} folder is a link`, SCRATCH_HINT);
  const folderReal = tryRealpath(io, folder);
  if (folderReal === undefined || !isInside(fold(real), fold(folderReal))) throw new RefusedFileError(`it leaves the ${SCRATCH} folder it names`, SCRATCH_HINT);
}

/**
 * True when `real` (resolved, with no link in it) is below the working folder's `.ai4snow`
 * folder, which must be a folder and no link, as the same resolver resolves it. Another
 * spelling the resolver keeps (a firmlink, a bind mount) shows no lines: the safe side.
 */
function inScratch(io: GuardFs, real: string, cwd: string): boolean {
  const folder = path.join(cwd, SCRATCH);
  if (!tryStat(io, folder, false)?.isDirectory()) return false;
  const folderReal = tryRealpath(io, folder);
  return folderReal !== undefined && isInside(real, folderReal);
}

/** Devices and process files, refused by name before anything is opened: opening a device can have effects. */
const DEVICE_PATH = process.platform === "win32" ? /^\\\\[.?]\\/ : /^\/(dev|proc|sys)(\/|$)/;

const changed = (): RefusedFileError => new RefusedFileError("it changed while it was checked", "run the command again");

/** No link in the last name, and a pipe swapped in does not make the open wait for a writer. */
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** The stat of `file` opened again as the guard opens it, or undefined when it cannot be. */
function reopened(io: GuardFs, file: string): BigIntStats | undefined {
  let fd: number;
  try {
    fd = io.open(file, OPEN_FLAGS);
  } catch {
    return undefined;
  }
  try {
    return io.fstat(fd);
  } finally {
    io.close(fd);
  }
}

/**
 * The local file `source` (resolved against the working folder) once the guard allows it.
 * Throws RefusedFileError for a refused file, or the file system's error (ENOENT, EACCES,
 * EISDIR, …).
 */
export function readLocalFile(source: string, options: FileGuardOptions): LocalFile {
  if (hasParent(source)) throw new RefusedFileError("its path has a .. segment", PARENT_HINT);
  const io = options.fs ?? NODE_GUARD_FS;
  const cwd = options.cwd ?? process.cwd();
  const resolved = path.resolve(cwd, source);
  const real = io.realpath(resolved);
  for (const name of [path.basename(resolved), path.basename(real)]) {
    const secret = secretName(name);
    if (secret) throw new RefusedFileError(`its name marks a secret file (${secret})`);
  }
  if (DEVICE_PATH.test(real)) throw new RefusedFileError("it is not a regular file", STDIN_HINT);
  let fd: number;
  try {
    fd = io.open(real, OPEN_FLAGS);
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "ELOOP" || code === "EMLINK") throw changed();
    throw error;
  }
  try {
    const opened = io.fstat(fd);
    if (opened.isDirectory()) throw Object.assign(new Error(`EISDIR: illegal operation on a directory, read '${resolved}'`), { code: "EISDIR" });
    if (!opened.isFile()) throw new RefusedFileError("it is not a regular file", STDIN_HINT);
    // The path, still free of links, names the opened file: every check below is about it. Its
    // own stat (no link followed in its last name) and the file it opens again are that file.
    const named = tryStat(io, real, false);
    const again = reopened(io, real);
    if (!named?.isFile() || !namesOpened(io, named, opened) || !again || !sameFile(again, opened) || fold(tryRealpath(io, resolved) ?? "") !== fold(real))
      throw changed();
    const roots = protectedRoots(io, options);
    const inside = roots.find((root) => isInside(fold(real), root.key) || isInside(fold(resolved), root.lexical)) ?? rootAbove(io, real, named, roots);
    if (inside) throw new RefusedFileError(inside.inside);
    checkScratch(io, source, cwd, real);
    // One name only, counted at the open, at the path's re-check and now: a link made in between
    // (where the open follows a link in the last name, or a folder above it was swapped) shows.
    const names = [opened.nlink, named.nlink, again.nlink, io.fstat(fd).nlink].reduce((most, count) => (count > most ? count : most));
    if (names > 1n) throw new RefusedFileError(`it has other hard links (${names} names in all)`, COPY_HINT);
    return { bytes: io.read(fd), scratch: inScratch(io, real, cwd) };
  } finally {
    io.close(fd);
  }
}
