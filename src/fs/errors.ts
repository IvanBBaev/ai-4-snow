import path from "node:path";

/** Errno codes that a later try may get past: another process holds the path, or a resource is short for a moment. */
const RETRYABLE = new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY", "EAGAIN", "EINTR", "EMFILE", "ENFILE"]);

/**
 * A local file failure this module gave up on (B-288 maps it to exit 2). It carries the errno
 * `code`, the path relative to the data or config folder and whether a retry may succeed: never
 * an absolute path and never the cause's message, which may hold one.
 */
export class LocalIoError extends Error {
  constructor(
    readonly code: string,
    readonly path: string,
    readonly retryable: boolean,
    readonly op: string,
  ) {
    super(`${op} ${path}: ${code}`);
    this.name = "LocalIoError";
  }
}

/** `file` relative to `root` with forward slashes; its base name alone when it is outside `root` or no root is given. */
export function relativePath(file: string, root?: string): string {
  const base = path.basename(file);
  if (!root) return base;
  const rel = path.relative(root, file);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) return base;
  return rel.split(path.sep).join("/");
}

/** The errno code of a thrown value, `UNKNOWN` when it has none. */
export function errnoCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? code : "UNKNOWN";
}

export function isRetryableCode(code: string): boolean {
  return RETRYABLE.has(code);
}

/** Wraps any thrown value as a LocalIoError for `file`; a LocalIoError passes through. */
export function toLocalIoError(error: unknown, op: string, file: string, root?: string): LocalIoError {
  if (error instanceof LocalIoError) return error;
  const code = errnoCode(error);
  return new LocalIoError(code, relativePath(file, root), isRetryableCode(code), op);
}
