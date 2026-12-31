// Reads the script to run, from a file or from stdin, and decodes it. Windows
// editors and shells save scripts as UTF-8 with a BOM, UTF-16 or a legacy code
// page; all but the last decode to the same string, and the last is refused
// instead of being sent as mojibake. Stdin is read asynchronously, never with a
// synchronous fd-0 read, and never from a TTY (that would wait for typing).
// A script file and every --file pass the local-file guard (local-file.ts, B-251).
//
// Read once (B-017): each path is read once, through the guard's file-system seam
// (`FileGuardOptions.fs`, node:fs by default), into one buffer. The script text
// the run analyses, hashes (scriptHash, inputHash) and posts, and each --file's
// parameter, length and SHA-256, come from that buffer; nothing reads the path
// again. CRLF becomes LF when the script is decoded, before anything sees it, so
// the hashes are over the text as sent and a script saved with CRLF hashes as its
// LF twin; a --file is fingerprinted by its bytes as read.

import { createHash } from "node:crypto";
import path from "node:path";
import { InputError, UsageError } from "./errors.js";
import { CREDENTIAL_VARIABLES, readLocalFile, RefusedFileError, type FileGuardOptions } from "./local-file.js";
import { codePointLabel, hiddenCharacters } from "./untrusted.js";

/** Largest script accepted on stdin. */
export const MAX_STDIN_BYTES = 5 * 1024 * 1024;

const LEGACY_HINT = "the script was saved in a legacy code page; re-save as UTF-8";

function decodeUtf16(bytes: Uint8Array, bigEndian: boolean): string {
  if (bytes.length % 2 !== 0) throw new InputError("the script is not valid UTF-16 (odd byte count)", "re-save the script as UTF-8");
  const le = bigEndian ? Buffer.from(bytes).swap16() : bytes;
  try {
    return new TextDecoder("utf-16le", { fatal: true }).decode(le);
  } catch {
    throw new InputError("the script is not valid UTF-16", "re-save the script as UTF-8");
  }
}

/**
 * No BOM, but most code units in the first 64 bytes have a zero high byte:
 * UTF-16LE as written by PowerShell 5.1 `>` and `Out-File`. Real UTF-8 source has no NUL bytes.
 */
function looksUtf16le(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length, 64) & ~1;
  if (end < 2 || bytes.length % 2 !== 0) return false;
  let highZeros = 0;
  let lowZeros = 0;
  for (let i = 0; i < end; i += 2) {
    if (bytes[i] === 0) lowZeros++;
    if (bytes[i + 1] === 0) highZeros++;
  }
  return highZeros * 2 >= end / 2 && lowZeros < highZeros;
}

/** Decodes script bytes (BOM, UTF-16LE heuristic, strict UTF-8) and normalises CRLF to LF. */
export function decodeScript(bytes: Uint8Array): string {
  let text: string;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    text = decodeUtf8(bytes.subarray(3));
  } else if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    text = decodeUtf16(bytes.subarray(2), false);
  } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    text = decodeUtf16(bytes.subarray(2), true);
  } else if (looksUtf16le(bytes)) {
    text = decodeUtf16(bytes, false);
  } else {
    text = decodeUtf8(bytes);
  }
  return text.replace(/\r\n/g, "\n");
}

function decodeUtf8(bytes: Uint8Array): string {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new InputError("the script is not valid UTF-8", LEGACY_HINT);
  }
  if (text.includes("\u0000")) throw new InputError("the script contains NUL bytes (saved as UTF-16?)", "re-save the script as UTF-8");
  return text;
}

/** Collects a stream asynchronously; more than `limit` bytes is an InputError. */
export async function readStdin(stream: AsyncIterable<string | Uint8Array>, limit = MAX_STDIN_BYTES): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    size += buffer.length;
    if (size > limit) {
      throw new InputError(
        `the script on stdin is larger than ${Math.round(limit / 1024 / 1024)} MB`,
        "pass a smaller script, or split the work into several runs",
      );
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

const READ_ERRORS: Record<string, string> = {
  ENOENT: "no such file",
  EISDIR: "is a directory, not a script file",
  EACCES: "permission denied",
  EPERM: "permission denied",
};

/** For a file the guard refuses: what is never read, and that a copy is no way around it. It names every variable the guard counts. */
const REFUSED_FILE_HINT =
  "ai-4-snow never reads its own folders, hidden entries of a home folder (~/.ssh, ~/.config, … but ~/.ai4snow), credential stores and files " +
  `(also where ${CREDENTIAL_VARIABLES.slice(0, -1).join(", ")} or ${CREDENTIAL_VARIABLES.at(-1) ?? ""} put them, and where their links lead) ` +
  "or secret files (.env, keys, .netrc, .npmrc, .pypirc) as a script or --file; " +
  "copy your own script or data file into the project (for example .ai4snow/), and never copy or link a secret file there";

export interface ScriptSource {
  stdin: AsyncIterable<string | Uint8Array>;
  stdinIsTTY: boolean;
}

export interface Script {
  text: string;
  /** A file in the working folder's `.ai4snow` folder (OD-37): findings may quote its lines. Never stdin. */
  scratch: boolean;
}

/**
 * The script named by `source`: a file path, or stdin when it is omitted or "-".
 * With no file and a TTY stdin it fails at once instead of waiting for typing.
 * `guard` carries the CLI's environment and working folder for the local-file guard, and
 * its file-system seam (`guard.fs`), through which the file is read once.
 */
export async function readScript(source: string | undefined, io: ScriptSource, guard: FileGuardOptions): Promise<Script> {
  let bytes: Uint8Array;
  let scratch = false;
  if (!source && io.stdinIsTTY) {
    throw new UsageError("no script: pass a script file or pipe one", "ai-4-snow run <file> -i <name>");
  }
  if (!source || source === "-") {
    bytes = await readStdin(io.stdin);
  } else {
    const file = path.resolve(guard.cwd ?? process.cwd(), source);
    try {
      ({ bytes, scratch } = readLocalFile(source, guard));
    } catch (error) {
      if (error instanceof RefusedFileError) throw new InputError(`refusing to read the script ${source}: ${error.reason}`, error.hint ?? REFUSED_FILE_HINT);
      const code = (error as { code?: string }).code ?? "";
      throw new InputError(
        `cannot read the script ${file}: ${READ_ERRORS[code] ?? (code || String(error))}`,
        "pass the path of an existing script file, or - for stdin",
      );
    }
  }
  const text = decodeScript(bytes);
  if (!text.trim()) throw new InputError("the script is empty");
  return { text, scratch };
}

/** All `--file` contents together; they travel in the posted form's first line. */
export const MAX_PARAM_FILES_BYTES = 1024 * 1024;

const PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/**
 * A name JavaScript or Rhino gives a meaning of its own (`__proto__`, `__parent__`, …): as a key of
 * the posted literal it would set the object's prototype or scope instead of carrying the file, so
 * the file would be hashed but never reach the script (B-017).
 */
const SPECIAL_NAME = /^__.*__$/;

export interface ParamFile {
  name: string;
  bytes: number;
  sha256: string;
}

/** At most this many distinct code points are listed in a --file warning; the rest are counted. */
const MAX_LISTED = 10;

/**
 * The warning for a `--file` whose text holds hidden characters (B-021): its name, their distinct
 * code points and their count, never the file's content. A script with them is refused
 * (META-HIDDEN-CHAR), but ordinary data carries some of them legitimately (right-to-left text, a
 * soft hyphen, an emoji's variation selector: FIX-105), so a parameter only warns; B-282's payload
 * analysis is to refuse one that reaches a script field.
 */
export function hiddenParamWarning(name: string, text: string): string | undefined {
  let count = 0;
  const seen = new Set<number>();
  for (const { codePoint } of hiddenCharacters(text)) {
    count++;
    seen.add(codePoint);
  }
  if (count === 0) return undefined;
  const codePoints = [...seen].sort((a, b) => a - b);
  const listed = codePoints.slice(0, MAX_LISTED).map(codePointLabel).join(", ");
  const more = codePoints.length > MAX_LISTED ? ` and ${codePoints.length - MAX_LISTED} more` : "";
  const counted = count === 1 ? "1 hidden character" : `${count} hidden characters`;
  return `--file ${name}: ${counted} (${listed}${more}); ordinary data carries some such characters (right-to-left marks, a soft hyphen in hyphenated text, an emoji's variation selector), but they can also hide or reorder text: check the file`;
}

/**
 * `--file name=path`: each file's text, decoded like a script (B-008), reaches the script as
 * `A4S.params.<name>` (B-614). Each file passes the local-file guard first (B-251) and is read
 * once, through `guard.fs`: its parameter, length and SHA-256 come from that one buffer. The
 * parameters and the files come back in name order, whatever the order of the flags, so the
 * posted form the input hash binds does not depend on it (B-017). A file with hidden characters
 * gets one warning (B-021).
 */
export function readParamFiles(
  specs: readonly string[],
  guard: FileGuardOptions,
): { params: Record<string, string>; files: ParamFile[]; warnings: string[]; contents: Record<string, Buffer> } {
  const read: { file: ParamFile; text: string; bytes: Buffer }[] = [];
  const warnings: string[] = [];
  let total = 0;
  for (const spec of specs) {
    const eq = spec.indexOf("=");
    const name = eq === -1 ? "" : spec.slice(0, eq);
    const source = eq === -1 ? "" : spec.slice(eq + 1);
    if (!PARAM_NAME.test(name) || !source) throw new UsageError(`--file ${spec}: expected name=path, with a name of letters, digits and _`);
    if (SPECIAL_NAME.test(name)) throw new UsageError(`--file ${name}: a name that starts and ends with __ means something else to JavaScript; choose another`);
    if (read.some((entry) => entry.file.name === name)) throw new UsageError(`--file ${name}: the name is given twice`);
    let bytes: Buffer;
    try {
      bytes = readLocalFile(source, guard).bytes;
    } catch (error) {
      if (error instanceof RefusedFileError)
        throw new InputError(`--file ${name}: refusing to read ${source}: ${error.reason}`, error.hint ?? REFUSED_FILE_HINT);
      const code = (error as { code?: string }).code ?? "";
      throw new InputError(`--file ${name}: cannot read ${path.resolve(guard.cwd ?? process.cwd(), source)}: ${READ_ERRORS[code] ?? (code || String(error))}`);
    }
    total += bytes.length;
    if (total > MAX_PARAM_FILES_BYTES) {
      throw new InputError(
        `--file: the files add up to more than ${MAX_PARAM_FILES_BYTES / 1024 / 1024} MB`,
        "pass less data, or load it on the instance (an attachment or a table)",
      );
    }
    let text: string;
    try {
      text = decodeScript(bytes);
    } catch (error) {
      if (error instanceof InputError) throw new InputError(`--file ${name}: ${error.message.replace(/^the script/, "the file")}`, error.hint);
      throw error;
    }
    read.push({ file: { name, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }, text, bytes });
    const warning = hiddenParamWarning(name, text);
    if (warning) warnings.push(warning);
  }
  read.sort((a, b) => (a.file.name < b.file.name ? -1 : a.file.name > b.file.name ? 1 : 0));
  const files = read.map((entry) => entry.file);
  // No prototype: every name, `constructor` included, is an own key that the POST carries.
  const params = Object.create(null) as Record<string, string>;
  for (const { file, text } of read) params[file.name] = text;
  // Each file's bytes, for the HMAC the journal keeps of it (B-239); never written anywhere.
  const contents = Object.create(null) as Record<string, Buffer>;
  for (const { file, bytes } of read) contents[file.name] = bytes;
  // Every file the input hash binds is a parameter the POST carries, and no other.
  if (Object.keys(params).join("\n") !== files.map((file) => file.name).join("\n")) throw new Error("--file: the parameters differ from the files read");
  return { params, files, warnings, contents };
}
