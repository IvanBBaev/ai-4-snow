// How far a history file is known clean (FIX-131): the note beside `<instance>.jsonl` that says up to which
// byte every line was found, or written, as the current scrub (src/history.ts) leaves it.
//
// The marker on a file's first line says which scrub rewrote it, not what was added since: an older CLI on
// the same data folder appends lines as it writes them, plain hashes and result values included. So a
// command reads the lines added after the noted byte, once, and the file is scrubbed again when one of
// them needs it. The note is only a saving: one that is missing, unreadable or of another file or scrub
// means the file is read from its start. It holds sizes, times and a short digest of the 256 bytes
// before the noted one, and no text of the journal.

import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync, rmSync, type BigIntStats } from "node:fs";
import { writeFileAtomic } from "./fs/atomic.js";
import { NOFOLLOW } from "./fs/ops.js";

/** A file's state when its lines were last found clean. */
export interface CleanNote {
  /** The scrub whose rules the lines meet. */
  scrub: number;
  /** The masking whose rules the lines' text meets (FIX-250); a note without one is an older CLI's, and says nothing. */
  mask?: number;
  /** Device, inode, size, modification and change times then: the same ones mean the same bytes. */
  signature: string;
  inode: string;
  /** Every line before this byte is clean; it comes right after a line end (or ends a marker line that has none). */
  offset: number;
  /** A digest of the bytes just before `offset`: another file, or one rewritten since, does not match it. */
  tail: string;
}

const TAIL_BYTES = 256;
/** A note is far shorter; a longer file is none. */
const MAX_NOTE_BYTES = 1024;

export const cleanNoteFile = (file: string): string => `${file}.clean`;

export function signatureOf(stat: BigIntStats): string {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

/** The digest of the (at most) 256 bytes before `offset` of an open file; undefined when they are not there. */
export function tailDigest(fd: number, offset: number): string | undefined {
  const tail = Buffer.alloc(Math.min(TAIL_BYTES, offset));
  for (let at = 0; at < tail.length;) {
    const read = readSync(fd, tail, at, tail.length - at, offset - tail.length + at);
    if (read === 0) return undefined;
    at += read;
  }
  return createHash("sha256").update(tail).digest("hex").slice(0, 16);
}

/**
 * The byte up to which an open file is known clean by `note`: its whole size when nothing about it
 * changed, the noted byte when the file only grew, and 0 (nothing is known) for anything else: no
 * note, another scrub's or masking's, another file, one cut or rewritten, or changed in place with its size kept.
 */
export function cleanUpTo(note: CleanNote | undefined, version: { scrub: number; mask: number }, fd: number, stat: BigIntStats): number {
  if (note === undefined || note.scrub !== version.scrub || note.mask !== version.mask) return 0;
  if (note.signature === signatureOf(stat)) return Number(stat.size);
  if (note.inode !== String(stat.ino) || BigInt(note.offset) >= stat.size) return 0;
  return tailDigest(fd, note.offset) === note.tail ? note.offset : 0;
}

function isNote(value: unknown): value is CleanNote {
  if (value === null || typeof value !== "object") return false;
  const { scrub, mask, signature, inode, offset, tail } = value as Record<string, unknown>;
  return (
    typeof scrub === "number" &&
    (mask === undefined || typeof mask === "number") &&
    typeof signature === "string" &&
    typeof inode === "string" &&
    typeof tail === "string" &&
    Number.isSafeInteger(offset) &&
    (offset as number) > 0
  );
}

/** Never through a link, and without waiting for a pipe's writer; 0 where the platform has no such flag. */
const READ_FLAGS = constants.O_RDONLY | NOFOLLOW | (constants.O_NONBLOCK ?? 0);

/** The note kept beside a history file, or undefined when there is none that reads as one. */
export function readCleanNote(file: string): CleanNote | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(cleanNoteFile(file), READ_FLAGS);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_NOTE_BYTES) return undefined;
    const text = Buffer.alloc(MAX_NOTE_BYTES);
    const note: unknown = JSON.parse(text.toString("utf8", 0, readSync(fd, text, 0, text.length, 0)));
    return isNote(note) ? note : undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Keeps the note beside its file (0600); one that cannot be written only costs the next command the read again. */
export function writeCleanNote(file: string, note: CleanNote): void {
  try {
    writeFileAtomic(cleanNoteFile(file), `${JSON.stringify(note)}\n`);
  } catch {
    /* the next command reads the lines again */
  }
}

/** Removes a file's note, with the file it is about. */
export function removeCleanNote(file: string): void {
  try {
    rmSync(cleanNoteFile(file), { force: true });
  } catch {
    /* a note without its file says nothing about the next one: the inode or the digest differs */
  }
}
