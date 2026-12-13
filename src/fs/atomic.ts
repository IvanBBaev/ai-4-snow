import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import path from "node:path";
import { errnoCode, toLocalIoError } from "./errors.js";
import { NOFOLLOW, nodeFs, type FsOps, type PathContext } from "./ops.js";
import { retryFs, type RetryOptions } from "./retry.js";

export const PRIVATE_FILE_MODE = 0o600;

export interface WriteFileAtomicOptions extends PathContext, RetryOptions {
  /** The file's mode; group and other bits are always dropped, and the default is 0600. */
  mode?: number;
  /** The random part of the temp file's name, injectable for tests. */
  randomName?: () => string;
}

/** Errno codes of a folder fsync that mean "this platform cannot": not a failure of the write. */
const DIR_FSYNC_UNSUPPORTED = new Set(["EINVAL", "EPERM", "EISDIR", "EACCES", "ENOTSUP", "EBADF"]);

/** Writes every byte of `data`, continuing after a short write. */
export function writeAll(fs: FsOps, fd: number, data: Uint8Array): void {
  let offset = 0;
  while (offset < data.length) {
    const written = fs.writeSync(fd, data, offset, data.length - offset);
    if (!(written > 0)) throw Object.assign(new Error("no progress"), { code: "EIO" });
    offset += written;
  }
}

/** Fsyncs a folder so a created or renamed entry survives a crash, where the platform allows it. */
export function fsyncDir(fs: FsOps, dir: string, platform: NodeJS.Platform = process.platform): void {
  if (platform === "win32") return;
  let fd: number;
  try {
    fd = fs.openSync(dir, constants.O_RDONLY);
  } catch (error) {
    if (DIR_FSYNC_UNSUPPORTED.has(errnoCode(error))) return;
    throw error;
  }
  try {
    fs.fsyncSync(fd);
  } catch (error) {
    if (!DIR_FSYNC_UNSUPPORTED.has(errnoCode(error))) throw error;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Replaces `file` with `data` by rename: the bytes go to a temp file created exclusively (and not
 * through a link) under a random name in the same folder, with mode 0600, fsynced, then renamed
 * over `file` (retried on Windows) and the folder fsynced. On any failure the temp file is
 * removed and the previous `file` is intact; the failure is a LocalIoError. A link or a folder at
 * `file` is refused: the write never follows a link.
 */
export function writeFileAtomic(file: string, data: string | Uint8Array, options: WriteFileAtomicOptions = {}): void {
  const { fs = nodeFs, root, platform = process.platform, sleep, randomName = () => randomBytes(8).toString("hex") } = options;
  const mode = (options.mode ?? PRIVATE_FILE_MODE) & 0o700;
  const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
  const dir = path.dirname(file);
  let temp: string | undefined;
  let fd: number | undefined;
  try {
    refuseLinkOrFolder(fs, file);
    for (let attempt = 0; fd === undefined; attempt++) {
      temp = path.join(dir, `.${path.basename(file)}.${randomName()}.tmp`);
      try {
        fd = fs.openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, mode);
      } catch (error) {
        if (errnoCode(error) !== "EEXIST" || attempt >= 4) throw error;
      }
    }
    writeAll(fs, fd, bytes);
    fs.fsyncSync(fd);
    const closing = fd;
    fd = undefined;
    fs.closeSync(closing);
    refuseLinkOrFolder(fs, file);
    const from = temp as string;
    retryFs(() => fs.renameSync(from, file), { platform, ...(sleep ? { sleep } : {}) });
    temp = undefined;
  } catch (error) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* the original failure is the one to report */
      }
    }
    if (temp !== undefined) {
      try {
        fs.unlinkSync(temp);
      } catch {
        /* best effort: the temp name is random and holds only what we wrote */
      }
    }
    throw toLocalIoError(error, "write", file, root);
  }
  try {
    fsyncDir(fs, dir, platform);
  } catch (error) {
    throw toLocalIoError(error, "write", file, root);
  }
}

function refuseLinkOrFolder(fs: FsOps, file: string): void {
  let info;
  try {
    info = fs.lstatSync(file);
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return;
    throw error;
  }
  if (info.isSymbolicLink()) throw Object.assign(new Error("link"), { code: "ELOOP" });
  if (!info.isFile()) throw Object.assign(new Error("not a file"), { code: "EISDIR" });
}
