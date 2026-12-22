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
//   - every hidden entry (a name that starts with ".") directly below a home folder, and all below
//     it, but .ai4snow: the homes are HOME, USERPROFILE, on Windows HOMEDRIVE+HOMEPATH, and the
//     account's, which no variable moves; the working folder's own .ai4snow folder is read in a
//     hidden folder too (FIX-025), but not what a hidden entry links to or is mounted at in it, nor
//     that folder where it is such an entry's target or mount itself (FIX-184);
//   - the credential stores ~/.ssh, ~/.aws, ~/.config/gcloud, ~/.azure, ~/.kube, ~/.docker,
//     ~/.gnupg and ~/.config/gh, the credential files ~/.pypirc and ~/.config/git/credentials,
//     the stores Windows keeps below %APPDATA% (gcloud, gnupg, GitHub CLI; where APPDATA points
//     and at its default below each home), and wherever the variables of CREDENTIAL_VARIABLES
//     move them: the files KUBECONFIG (a list), AWS_SHARED_CREDENTIALS_FILE, AWS_CONFIG_FILE,
//     AWS_WEB_IDENTITY_TOKEN_FILE, GOOGLE_APPLICATION_CREDENTIALS, REGISTRY_AUTH_FILE,
//     PGPASSFILE, TF_CLI_CONFIG_FILE and NPM_CONFIG_USERCONFIG name, the folders DOCKER_CONFIG,
//     GNUPGHOME, GH_CONFIG_DIR, CLOUDSDK_CONFIG and AZURE_CONFIG_DIR name, and gh and
//     git/credentials below XDG_CONFIG_HOME (FIX-025);
//   - where a link in a credential store points out of it: each store is walked, at most
//     STORE_WALK deep and wide, and a store that cannot be walked whole (too large, a folder that
//     cannot be listed, or one that went away while it was walked) leaves only the working
//     folder's .ai4snow folder readable, as does a home that cannot be listed or is too large
//     (FIX-025);
//   - secret files by name: .env*, *.env, *.pem, *.key, .netrc (_netrc), .git-credentials, .npmrc,
//     .pypirc;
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
// a file with the same id on another volume), or by moving a store's folder away and putting
// another in its place while the store is walked.

import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  opendirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  type BigIntStats,
  type Dirent,
} from "node:fs";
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

/** A folder's entry as the walk of a credential store reads it: an fs.Dirent, a link as a link. */
export interface GuardEntry {
  name: string;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}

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
  /**
   * A folder's entries with their types, no link followed: at most `limit` + 1, read one by one, so
   * that a folder with more than `limit` shows without being read whole. Throws like opendir.
   */
  list(dir: string, limit: number): GuardEntry[];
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
  list: (dir, limit) => {
    const handle = opendirSync(dir);
    try {
      const entries: Dirent[] = [];
      for (let entry = handle.readSync(); entry !== null; entry = handle.readSync()) {
        entries.push(entry);
        if (entries.length > limit) break;
      }
      return entries;
    } finally {
      handle.closeSync();
    }
  },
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
const SECRET_NAME = /^\.env|\.env$|\.(pem|key)$|^[._]netrc$|^\.git-credentials$|^\.npmrc$|^\.pypirc$/;

/** The usual credential stores below a home folder (B-251; FIX-025). */
const HOME_STORES = [".ssh", ".aws", ".config/gcloud", ".azure", ".kube", ".docker", ".gnupg", ".config/gh"];
/** Credential files below a home folder: PyPI's, and git's second file of plain credentials (FIX-025). */
const HOME_CREDENTIAL_FILES = [".pypirc", ".config/git/credentials"];
/** The stores that Windows keeps below %APPDATA% instead (gcloud, Gpg4win, gh). */
const APPDATA_STORES = ["gcloud", "gnupg", "GitHub CLI"];
/** Variables that move a credential store to the folder they name (FIX-025). */
const STORE_FOLDER_VARIABLES = ["DOCKER_CONFIG", "GNUPGHOME", "GH_CONFIG_DIR", "CLOUDSDK_CONFIG", "AZURE_CONFIG_DIR"];
/**
 * Variables that name a credential file (FIX-025), each by name: a pattern such as `*_FILE` would
 * refuse a project's own data. KUBECONFIG names a list of files.
 */
const CREDENTIAL_FILE_VARIABLES = [
  "KUBECONFIG",
  "AWS_SHARED_CREDENTIALS_FILE",
  "AWS_CONFIG_FILE",
  "AWS_WEB_IDENTITY_TOKEN_FILE",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "REGISTRY_AUTH_FILE",
  "PGPASSFILE",
  "TF_CLI_CONFIG_FILE",
  "NPM_CONFIG_USERCONFIG",
];
/** Every variable whose place the guard refuses (FIX-025), as the hint and the docs name them. */
export const CREDENTIAL_VARIABLES: readonly string[] = [...CREDENTIAL_FILE_VARIABLES, ...STORE_FOLDER_VARIABLES, "XDG_CONFIG_HOME"];

/**
 * How far the guard walks each credential store for links that point out of it (FIX-025): its
 * folders down to `depth` levels below it, and at most `entries` entries, those of the folders its
 * links lead to included. A store it cannot walk whole leaves only the working folder's `.ai4snow`
 * folder readable.
 */
export const STORE_WALK = { depth: 12, entries: 10_000 } as const;

/** The classes of path a refusal names (FIX-025). */
const STORE = "a credential store";
const CREDENTIAL = "a credential file";
const HIDDEN = "a hidden entry of the home folder";

/** Why the guard could not check every link out of a store or a home (FIX-025): it then reads only the working folder's .ai4snow folder. */
interface Cut {
  reason: string;
  hint: string;
}

const STORE_HINT =
  "copy the script or file into the working folder's .ai4snow folder: while a credential store cannot be checked for links, ai-4-snow reads no other file";
const CHANGED_HINT =
  "run the command again, or copy the script or file into the working folder's .ai4snow folder: while a credential store changes as it is checked, ai-4-snow reads no other file";

interface Place {
  /** What the reason calls it: "~/.kube", "ai-4-snow's config folder", "the folder DOCKER_CONFIG names", … */
  place: string;
  /** Its class of path, named after it (FIX-025); none where the place says what it is. */
  kind?: string;
}

interface Candidate extends Place {
  at: string;
}

interface Root extends Candidate {
  real: string;
  /** Folded realpath and folded lexical path, for the comparisons. */
  key: string;
  lexical: string;
  stat: BigIntStats;
}

/** Why a file is refused: it is the protected place itself (`self`), or below it. */
const describe = ({ place, kind }: Place, self: boolean): string => `it is ${self ? "" : "in "}${place}${kind ? ` (${kind})` : ""}`;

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

/** A home folder to protect, and how a refusal names it without its path. */
interface Home {
  at: string;
  name: string;
}

/**
 * The home folders to protect: the environment's (HOME, USERPROFILE and, on Windows,
 * HOMEDRIVE+HOMEPATH) and the account's, which no variable moves.
 */
function homes(env: Env, platform: NodeJS.Platform): Home[] {
  const found: [string | undefined, string][] = [
    [env.HOME, "the home folder in HOME"],
    [env.USERPROFILE, "the home folder in USERPROFILE"],
    [homedir(), "this process's home folder"],
  ];
  const drive = `${env.HOMEDRIVE ?? ""}${env.HOMEPATH ?? ""}`;
  if ([platform, process.platform].includes("win32") && env.HOMEPATH && path.isAbsolute(drive))
    found.push([drive, "the home folder in HOMEDRIVE and HOMEPATH"]);
  try {
    found.push([userInfo().homedir, "the account's home folder"]);
  } catch {
    // No account entry (some containers): the other homes stand.
  }
  const out: Home[] = [];
  for (const [at, name] of found) if (at && !out.some((home) => home.at === at)) out.push({ at, name });
  return out;
}

/** ai-4-snow's own folders and the paths AI4SNOW_* variables hold (B-251): profiles may link out of them. */
function ownCandidates({ env, platform }: FileGuardOptions, users: readonly string[]): Candidate[] {
  const out: Candidate[] = [];
  const own = (place: string, at: string): void => {
    out.push({ place, at });
  };
  const defaults = Object.fromEntries(Object.entries(env).filter(([name]) => !/^AI4SNOW_(HOME|CONFIG|DATA)$/i.test(name)));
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
  for (const [name, value] of Object.entries(env)) {
    const at = value?.trim();
    if (/^AI4SNOW_/i.test(name) && at && path.isAbsolute(at)) own(`the path set in ${name}`, at);
  }
  return out;
}

/** The credential stores and files: below each home, below %APPDATA%, and wherever variables move them (FIX-025). */
function storeCandidates(env: Env, users: readonly string[], cwd: string): Candidate[] {
  const out: Candidate[] = [];
  for (const home of users) {
    for (const store of HOME_STORES) out.push({ place: `~/${store}`, kind: STORE, at: path.join(home, store) });
    for (const file of HOME_CREDENTIAL_FILES) out.push({ place: `~/${file}`, kind: CREDENTIAL, at: path.join(home, file) });
  }
  // Where APPDATA points and, so that moving APPDATA opens nothing, at its default below each
  // home. Checked on every platform: a folder that does not exist protects nothing.
  for (const roaming of new Set([env.APPDATA, ...users.map((home) => path.join(home, "AppData", "Roaming"))])) {
    if (roaming) for (const store of APPDATA_STORES) out.push({ place: `%APPDATA%\\${store}`, kind: STORE, at: path.resolve(cwd, roaming, store) });
  }
  // A variable moves its store wherever it points; a relative value starts at the working folder.
  for (const name of STORE_FOLDER_VARIABLES) {
    const value = env[name];
    if (value) out.push({ place: `the folder ${name} names`, kind: STORE, at: path.resolve(cwd, value) });
  }
  for (const name of CREDENTIAL_FILE_VARIABLES) {
    for (const value of valuesOf(env, name)) {
      for (const file of name === "KUBECONFIG" ? value.split(path.delimiter) : [value]) {
        if (file) out.push({ place: `a file ${name} names`, kind: CREDENTIAL, at: path.resolve(cwd, file) });
      }
    }
  }
  const xdg = env.XDG_CONFIG_HOME;
  if (xdg) {
    out.push({ place: "$XDG_CONFIG_HOME/gh", kind: STORE, at: path.resolve(cwd, xdg, "gh") });
    out.push({ place: "$XDG_CONFIG_HOME/git/credentials", kind: CREDENTIAL, at: path.resolve(cwd, xdg, "git", "credentials") });
  }
  return out;
}

/** A variable's values: npm reads its own in any letter case (npm sets `npm_config_userconfig`). */
function valuesOf(env: Env, name: string): string[] {
  const names = name.startsWith("NPM_CONFIG_") ? Object.keys(env).filter((key) => key.toUpperCase() === name) : [name];
  return names.map((key) => env[key]).filter((value): value is string => Boolean(value));
}

/** The folder is gone, or no folder: nothing below it to protect. */
const gone = (error: unknown): boolean => ["ENOENT", "ENOTDIR"].includes((error as { code?: string }).code ?? "");

/** A folder this user cannot enter holds nothing this user can reach through it, links included. */
const enterable = (io: GuardFs, dir: string): boolean => tryStat(io, `${dir}${path.sep}.`) !== undefined;

/** A home that could not be checked for hidden entries (FIX-025): its own reason and hint, naming it. */
function homeCut(home: Home, why: string, until: string): Cut {
  return {
    reason: `it may be the target of a link among the hidden entries of ${home.name}, which ${why} (${HIDDEN})`,
    hint: `copy the script or file into the working folder's .ai4snow folder: while ${home.name} ${until}, ai-4-snow reads no other file`,
  };
}

/**
 * Every hidden entry directly below each home but .ai4snow (FIX-025), listed so that one that is
 * a link protects where it points. `cut` when a home that can be entered cannot be listed, or holds
 * more than STORE_WALK.entries entries; the entries read are kept, and the other homes listed.
 */
function hiddenCandidates(io: GuardFs, users: readonly Home[]): { list: Candidate[]; cut?: Cut } {
  const list: Candidate[] = [];
  let cut: Cut | undefined;
  for (const home of users) {
    let entries: GuardEntry[];
    try {
      entries = io.list(home.at, STORE_WALK.entries);
    } catch (error) {
      if (!gone(error) && enterable(io, home.at)) cut ??= homeCut(home, "cannot be listed", "cannot be listed");
      continue;
    }
    if (entries.length > STORE_WALK.entries) {
      cut ??= homeCut(home, `holds more than ${STORE_WALK.entries} entries to check`, `holds more than ${STORE_WALK.entries} entries`);
    }
    for (const { name } of entries) {
      if (name.startsWith(".") && fold(name) !== SCRATCH) list.push({ place: `~/${name}`, kind: HIDDEN, at: path.join(home.at, name) });
    }
  }
  return { list, cut };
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
      if (real !== undefined && !isInside(fold(real), root.key)) out.push({ place: "an instance profile", at: real });
    }
  }
  return out;
}

/**
 * Where the links in the credential stores point out of them (FIX-025), as `profileTargets` does
 * for profiles: each store's folders are listed breadth-first, and a link whose target is outside
 * the store adds that target, which is walked in turn when it is a folder. A store that cannot be
 * walked whole fails closed: `cut` says why. A folder this user cannot enter is passed over, since
 * nothing below it can be reached.
 */
function linksOut(io: GuardFs, stores: readonly Root[]): { targets: Candidate[]; cut?: Cut } {
  const targets: Candidate[] = [];
  const walked = new Set<string>();
  let cut: Cut | undefined;
  for (const store of stores) {
    if (!store.stat.isDirectory() || walked.has(store.key)) continue;
    walked.add(store.key);
    // Every store is walked, also after one that could not be: its links still protect their targets.
    const stopped = walkStore(io, store, walked, targets);
    cut ??= stopped;
  }
  return { targets, cut };
}

/** Walks one store as far as STORE_WALK allows, adding to `targets`; why it could not walk it whole, if so. */
function walkStore(io: GuardFs, store: Root, walked: Set<string>, targets: Candidate[]): Cut | undefined {
  const mayLink = `it may be the target of a link in ${store.place} (${STORE}), which`;
  let stopped: Cut | undefined;
  let left = STORE_WALK.entries;
  const queue = [{ dir: store.real, depth: 0 }];
  for (let next = queue.shift(); next; next = queue.shift()) {
    let entries: GuardEntry[];
    try {
      entries = io.list(next.dir, left);
    } catch (error) {
      // Each folder in the queue was resolved or listed a moment ago: gone now, it was moved away or
      // swapped while the store was walked, and the links it held are unknown.
      if (gone(error)) stopped ??= { reason: `${mayLink} changed while it was checked`, hint: CHANGED_HINT };
      else if (enterable(io, next.dir)) stopped ??= { reason: `${mayLink} has a folder that cannot be listed`, hint: STORE_HINT };
      continue;
    }
    const over = entries.length > left;
    left -= entries.length;
    for (const entry of entries) {
      const at = path.join(next.dir, entry.name);
      let folder = entry.isDirectory() && !entry.isSymbolicLink() ? at : undefined;
      if (entry.isSymbolicLink()) {
        const real = tryRealpath(io, at);
        if (real === undefined || isInside(fold(real), store.key)) continue;
        targets.push({ place: `the target of a link in ${store.place}`, kind: STORE, at: real });
        folder = tryStat(io, real)?.isDirectory() && !walked.has(fold(real)) ? real : undefined;
        if (folder !== undefined) walked.add(fold(real));
      }
      if (folder === undefined) continue;
      if (next.depth < STORE_WALK.depth) queue.push({ dir: folder, depth: next.depth + 1 });
      else stopped ??= { reason: `${mayLink} has folders more than ${STORE_WALK.depth} levels deep to check`, hint: STORE_HINT };
    }
    if (over) return stopped ?? { reason: `${mayLink} holds more than ${STORE_WALK.entries} entries to check`, hint: STORE_HINT };
  }
  return stopped;
}

interface Protection {
  roots: Root[];
  homes: Home[];
  /** Why the guard could not check every link out of a store or a home (FIX-025): it then reads only the working folder's .ai4snow folder. */
  cut?: Cut;
}

function protectedRoots(io: GuardFs, options: FileGuardOptions, cwd: string): Protection {
  const users = homes(options.env, options.platform);
  const folders = users.map((home) => home.at);
  const own = resolveRoots(io, ownCandidates(options, folders));
  const stores = resolveRoots(io, storeCandidates(options.env, folders, cwd));
  const hidden = hiddenCandidates(io, users);
  const walk = linksOut(io, stores);
  // In this order, so that the most specific place names the reason: a store before the hidden entry it is in.
  const roots = [...own, ...resolveRoots(io, profileTargets(io, own)), ...stores, ...resolveRoots(io, hidden.list), ...resolveRoots(io, walk.targets)];
  return { roots, homes: users, cut: hidden.cut ?? walk.cut };
}

/**
 * Whether the hidden entry resolved to `key` (folded) counts for a file in the working folder's
 * .ai4snow folder, resolved to `scratch` (FIX-184): only an entry that is that folder or is in it.
 * One above it holds the whole project, which keeps its .ai4snow folder. Undefined `scratch`: the
 * file is not in that folder, and every hidden entry counts.
 */
const hiddenCounts = (key: string, scratch: string | undefined): boolean => scratch === undefined || isInside(key, fold(scratch));

/** The first root that the file is or is below, by its resolved path or its path as given. */
function rootOf(roots: readonly Root[], real: string, resolved: string): { root: Root; self: boolean } | undefined {
  for (const root of roots) {
    if (isInside(fold(real), root.key)) return { root, self: fold(real) === root.key };
    if (isInside(fold(resolved), root.lexical)) return { root, self: fold(resolved) === root.lexical };
  }
  return undefined;
}

/** The roots by device and inode; the first of those with the same one. */
function rootsById(roots: readonly Root[]): Map<string, Root> {
  const byId = new Map<string, Root>();
  for (const root of roots) {
    const id = idOf(root.stat);
    if (id !== undefined && !byId.has(id)) byId.set(id, root);
  }
  return byId;
}

/**
 * The root that the file (`named`, its path's stat) or one of the folders above it is, by
 * device and inode: bind mounts, firmlinks, other spellings of a protected folder. For a file in
 * the working folder's .ai4snow folder (`scratch`), a hidden entry counts up to that folder and not
 * above it (FIX-184).
 */
function rootAbove(io: GuardFs, file: string, named: BigIntStats, roots: readonly Root[], scratch?: string): { root: Root; self: boolean } | undefined {
  const byId = rootsById(roots);
  // Its own map, so that a hidden entry passed over never hides another root of the same folder.
  const above = scratch === undefined ? byId : rootsById(roots.filter((root) => root.kind !== HIDDEN));
  const own = byId.get(idOf(named) ?? "");
  if (own) return { root: own, self: true };
  for (let at = path.dirname(file); ;) {
    const stat = tryStat(io, at);
    const from = hiddenCounts(fold(at), scratch) ? byId : above;
    const root = stat && from.get(idOf(stat) ?? "");
    if (root) return { root, self: false };
    const up = path.dirname(at);
    if (up === at) return undefined;
    at = up;
  }
}

const pathParts = (file: string): string[] => file.split(path.sep).filter(Boolean);

/** The hidden entry directly below `home`, but .ai4snow, that `file` is or is below, and the reason (FIX-025); both absolute. */
function hiddenBelow(file: string, home: string): { at: string; reason: string } | undefined {
  if (!isInside(fold(file), fold(home))) return undefined;
  const depth = pathParts(home).length;
  const name = pathParts(file)[depth];
  if (name === undefined || !name.startsWith(".") || fold(name) === SCRATCH) return undefined;
  let at = file;
  for (let below = pathParts(file).length - depth - 1; below > 0; below--) at = path.dirname(at);
  return { at, reason: describe({ place: `~/${name}`, kind: HIDDEN }, at === file) };
}

/**
 * The hidden entry of a home that the file is or is below, by its resolved path or its path as given,
 * listed or not; for a file in the working folder's .ai4snow folder (`scratch`), as `hiddenCounts` says.
 */
function hiddenEntry(io: GuardFs, users: readonly Home[], real: string, resolved: string, scratch?: string): string | undefined {
  for (const home of users) {
    const lexical = path.resolve(home.at);
    const homeReal = tryRealpath(io, lexical);
    for (const entry of [homeReal === undefined ? undefined : hiddenBelow(real, homeReal), hiddenBelow(resolved, lexical)]) {
      if (!entry) continue;
      const at = scratch === undefined ? undefined : tryRealpath(io, entry.at);
      if (at === undefined || hiddenCounts(fold(at), scratch)) return entry.reason;
    }
  }
  return undefined;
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
 * The working folder's `.ai4snow` folder, resolved, when `real` (resolved, with no link in it) is
 * below it. It must be a folder and no link, as the same resolver resolves it. Another spelling
 * the resolver keeps (a firmlink, a bind mount) shows no lines: the safe side.
 */
function inScratch(io: GuardFs, real: string, cwd: string): string | undefined {
  const folder = path.join(cwd, SCRATCH);
  if (!tryStat(io, folder, false)?.isDirectory()) return undefined;
  const folderReal = tryRealpath(io, folder);
  return folderReal !== undefined && isInside(real, folderReal) ? folderReal : undefined;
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
    const { roots, homes: users, cut } = protectedRoots(io, options, cwd);
    // The working folder's own .ai4snow folder is read in a hidden folder of the home too, so a
    // project kept there keeps its scratch folder (FIX-025). Only the hidden entries above that
    // folder are passed over (FIX-184): one that links into it or is mounted there stays refused, as
    // do the stores, the places variables name and the targets of their links.
    const scratch = inScratch(io, real, cwd);
    const byPath = roots.filter((root) => root.kind !== HIDDEN || hiddenCounts(root.key, scratch));
    const found = rootOf(byPath, real, resolved) ?? rootAbove(io, real, named, roots, scratch);
    if (found) throw new RefusedFileError(describe(found.root, found.self));
    const hidden = hiddenEntry(io, users, real, resolved, scratch);
    if (hidden) throw new RefusedFileError(hidden);
    checkScratch(io, source, cwd, real);
    if (cut && scratch === undefined) throw new RefusedFileError(cut.reason, cut.hint);
    // One name only, counted at the open, at the path's re-check and now: a link made in between
    // (where the open follows a link in the last name, or a folder above it was swapped) shows.
    const names = [opened.nlink, named.nlink, again.nlink, io.fstat(fd).nlink].reduce((most, count) => (count > most ? count : most));
    if (names > 1n) throw new RefusedFileError(`it has other hard links (${names} names in all)`, COPY_HINT);
    return { bytes: io.read(fd), scratch: scratch !== undefined };
  } finally {
    io.close(fd);
  }
}
