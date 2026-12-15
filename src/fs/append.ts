import { constants } from "node:fs";
import path from "node:path";
import { fsyncDir, PRIVATE_FILE_MODE, writeAll } from "./atomic.js";
import { errnoCode, LocalIoError, relativePath, toLocalIoError } from "./errors.js";
import { NOFOLLOW, NONBLOCK, nodeFs, type PathContext } from "./ops.js";

export interface AppendLineOptions extends PathContext {
  platform?: NodeJS.Platform;
}

/**
 * Appends `line` and a newline to `file` and fsyncs it; when this call created the file (mode
 * 0600, never through a link) it also fsyncs the folder, where the platform allows. The line is
 * one write in append mode. A failure is a LocalIoError; after a torn write the file may end in
 * a partial line, which a reader of the journal must tolerate, and after a failed fsync or close
 * the whole line may be there. Anything but a regular file at `file` is refused, a
 * FIFO without waiting for its reader. Returns whether the file was created.
 */
export function appendLine(file: string, line: string, options: AppendLineOptions = {}): boolean {
  const { fs = nodeFs, root, platform = process.platform } = options;
  if (line.includes("\n") || line.includes("\r")) throw new LocalIoError("EINVAL", relativePath(file, root), false, "append");
  const bytes = Buffer.from(`${line}\n`, "utf8");
  let fd: number | undefined;
  let created = false;
  try {
    for (let attempt = 0; fd === undefined; attempt++) {
      try {
        fd = fs.openSync(file, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, PRIVATE_FILE_MODE);
        created = true;
      } catch (error) {
        if (errnoCode(error) !== "EEXIST") throw error;
        try {
          fd = fs.openSync(file, constants.O_WRONLY | constants.O_APPEND | NOFOLLOW | NONBLOCK);
        } catch (second) {
          // Removed between the two opens: try to create it again.
          if (errnoCode(second) !== "ENOENT" || attempt >= 4) throw second;
        }
      }
    }
    if (!fs.fstatSync(fd).isFile()) throw Object.assign(new Error("not a file"), { code: "EISDIR" });
    writeAll(fs, fd, bytes);
    fs.fsyncSync(fd);
    const closing = fd;
    fd = undefined;
    fs.closeSync(closing);
    if (created) fsyncDir(fs, path.dirname(file), platform);
    return created;
  } catch (error) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* the original failure is the one to report */
      }
    }
    throw toLocalIoError(error, "append", file, root);
  }
}
