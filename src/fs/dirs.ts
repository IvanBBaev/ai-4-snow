import path from "node:path";
import { toLocalIoError } from "./errors.js";
import { nodeFs, type PathContext } from "./ops.js";

export const PRIVATE_DIR_MODE = 0o700;

/**
 * Creates `dir` and every missing folder above it with mode 0700 and returns the folders it
 * created. A folder that exists is left as it is (its mode is the user's), but the last name must
 * be a real folder: a link there, or a file, is refused, and so is a failure of any kind
 * (LocalIoError). Links above the last name are the user's choice and are followed.
 */
export function mkdirPrivate(dir: string, context: PathContext = {}): string[] {
  const fs = context.fs ?? nodeFs;
  const target = path.resolve(dir);
  const missing: string[] = [];
  try {
    for (let current = target; ; current = path.dirname(current)) {
      const info = lstatOrNull(fs, current);
      if (info) {
        if (current === target && (info.isSymbolicLink() || !info.isDirectory())) throw errno(info.isSymbolicLink() ? "ELOOP" : "ENOTDIR");
        if (current !== target && !info.isDirectory() && !info.isSymbolicLink()) throw errno("ENOTDIR");
        break;
      }
      missing.push(current);
      if (path.dirname(current) === current) break;
    }
  } catch (error) {
    throw toLocalIoError(error, "mkdir", target, context.root);
  }
  const created: string[] = [];
  for (const folder of missing.reverse()) {
    try {
      fs.mkdirSync(folder, { mode: PRIVATE_DIR_MODE });
      created.push(folder);
    } catch (error) {
      // Another process made it in the meantime: fine only if it is a real folder.
      if ((error as { code?: unknown }).code === "EEXIST") {
        try {
          const info = fs.lstatSync(folder);
          if (info.isDirectory() && !info.isSymbolicLink()) continue;
        } catch {
          /* reported below as the original failure */
        }
      }
      throw toLocalIoError(error, "mkdir", folder, context.root);
    }
  }
  return created;
}

function lstatOrNull(fs: NonNullable<PathContext["fs"]>, file: string): ReturnType<NonNullable<PathContext["fs"]>["lstatSync"]> | null {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return null;
    throw error;
  }
}

function errno(code: string): Error {
  return Object.assign(new Error(code), { code });
}
