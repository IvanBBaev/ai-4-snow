// How a file of the knowledge is opened to be read (FIX-255, FIX-318): without waiting for a pipe's writer, and only as a
// regular file. A pipe in the place of one would hold the command for good, and a device may never end. A leaf: every
// reader of the knowledge can import it.

import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import path from "node:path";

/** An open waits for no pipe's writer. Windows has no such flag, and no such pipe in a folder. */
const NONBLOCK = constants.O_NONBLOCK ?? 0;
/** What is no regular file (a folder, a pipe, a device) in the place of a file of the knowledge: the error Node gives for the read of a folder. */
const notAFile = (file: string): Error => Object.assign(new Error(`${path.basename(file)} is not a regular file`), { code: "EISDIR", syscall: "read" });

/**
 * Opens a file of the knowledge to read it, without waiting for a pipe's writer. The handle is judged, not the path: what
 * is no regular file (a folder, a pipe, a link to a device) is refused, as its read may never end or give no rows (FIX-255).
 */
export function openRegular(file: string): number {
  const fd = openSync(file, constants.O_RDONLY | NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw notAFile(file);
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  return fd;
}

/** The text of a file of the knowledge, opened as openRegular opens it (FIX-318). */
export function readRegular(file: string): string {
  const fd = openRegular(file);
  try {
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}
