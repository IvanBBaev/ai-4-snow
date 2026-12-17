// The per-instance content-addressed object store (B-242, OD-19 P3): masked documents kept under
// `<data>/history/<instance>/objects/<kind>/<name>.json`, one area per kind. An object is the envelope
// `{kind, maskVersion, createdAt, contentHmac, content}` named by its HMAC under the instance's key, so equal
// content is kept once, a name reveals nothing, and a name always matches its content. No instance shares an object.

import { createHmac } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, unlinkSync, type Stats } from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "../fs/atomic.js";
import { mkdirPrivate } from "../fs/dirs.js";

export const OBJECT_KINDS = ["spill"] as const;
export type ObjectKind = (typeof OBJECT_KINDS)[number];

/** The name of an object: 64 hex digits of the HMAC. */
export const OBJECT_NAME = /^[0-9a-f]{64}$/;

/** An object larger than this is never read: the store holds run documents, which are bounded long before. */
const MAX_OBJECT_BYTES = 256 * 1024 * 1024;

export interface ObjectEnvelope {
  kind: ObjectKind;
  maskVersion: number;
  /** ISO time the object was first written. */
  createdAt: string;
  contentHmac: string;
  content: unknown;
}

export const objectsFolder = (home: string, instance: string, kind: ObjectKind): string => path.join(home, "history", instance, "objects", kind);

/** JSON with every object's keys in order, so equal content is equal text. */
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) => {
    if (inner && typeof inner === "object" && !Array.isArray(inner)) {
      return Object.fromEntries(Object.entries(inner as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    }
    return inner;
  });
}

/** The HMAC that names `content` of `kind` under `key`. */
export function contentHmac(key: Buffer, kind: ObjectKind, content: unknown): string {
  return createHmac("sha256", key)
    .update(`${kind}\0${stableJson(content)}`)
    .digest("hex");
}

export interface PutOptions {
  home: string;
  instance: string;
  kind: ObjectKind;
  key: Buffer;
  maskVersion: number;
  now: number;
}

/**
 * Writes `content` as an object and returns its name. An object that is there already is kept as it is (its creation
 * time stays, so expiry counts from the first write). Temp file and rename, 0600 in 0700 folders: concurrent writers
 * of one name leave one whole file.
 */
export function putObject(options: PutOptions, content: unknown): string {
  const { home, instance, kind, key, maskVersion, now } = options;
  const name = contentHmac(key, kind, content);
  const dir = objectsFolder(home, instance, kind);
  mkdirPrivate(dir);
  const file = path.join(dir, `${name}.json`);
  if (lstatOrUndefined(file)) return name;
  const envelope: ObjectEnvelope = { kind, maskVersion, createdAt: new Date(now).toISOString(), contentHmac: name, content };
  writeFileAtomic(file, JSON.stringify(envelope));
  return name;
}

export type ReadFailure = "absent" | "invalid";

/**
 * The object `name`, or why not. `invalid`: a link, a file that does not parse, or one whose kind, name or content
 * does not match (a name always matches its content). Never follows a link.
 */
export function readObject(home: string, instance: string, kind: ObjectKind, name: string, key: Buffer): ObjectEnvelope | ReadFailure {
  if (!OBJECT_NAME.test(name)) return "absent";
  const file = path.join(objectsFolder(home, instance, kind), `${name}.json`);
  const info = lstatOrUndefined(file);
  if (!info) return "absent";
  if (!info.isFile() || info.size > MAX_OBJECT_BYTES) return "invalid";
  try {
    const envelope = JSON.parse(readFileSync(file, "utf8")) as ObjectEnvelope;
    if (envelope.kind !== kind || envelope.contentHmac !== name || contentHmac(key, kind, envelope.content) !== name) return "invalid";
    if (typeof envelope.maskVersion !== "number" || Number.isNaN(Date.parse(envelope.createdAt))) return "invalid";
    return envelope;
  } catch {
    return "invalid";
  }
}

/** A `createdAt` this far ahead of the clock (or not a time) is not one a write made: the object counts as expired. */
const CLOCK_SLACK_MS = 60_000;

/** Whether an object made at `createdAt` is past `maxAgeMs` (null: never) at `now`: at exactly the limit it still reads. */
export function expired(createdAt: string, maxAgeMs: number | null, now: number): boolean {
  if (maxAgeMs === null) return false;
  const made = Date.parse(createdAt);
  return !Number.isFinite(made) || made - now > CLOCK_SLACK_MS || now - made > maxAgeMs;
}

/**
 * Deletes the instance's expired objects of `kind` (no daemon: `history` commands and a run that spills call it); a file that does not
 * parse is judged by its modification time. Returns how many were removed. A failure to list or remove is skipped.
 */
export function sweepExpired(home: string, instance: string, kind: ObjectKind, maxAgeMs: number | null, now: number): number {
  if (maxAgeMs === null) return 0;
  const dir = objectsFolder(home, instance, kind);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const entry of names) {
    if (!/^[0-9a-f]{64}\.json$/.test(entry)) continue;
    const file = path.join(dir, entry);
    const info = lstatOrUndefined(file);
    if (!info?.isFile()) continue;
    let made: string | number;
    try {
      made = (JSON.parse(readFileSync(file, "utf8")) as ObjectEnvelope).createdAt;
    } catch {
      made = info.mtimeMs;
    }
    const at = typeof made === "number" ? made : Date.parse(made);
    if (Number.isNaN(at) || now - at > maxAgeMs) {
      try {
        unlinkSync(file);
        removed++;
      } catch {
        /* still there: the next sweep tries again */
      }
    }
  }
  return removed;
}

function lstatOrUndefined(file: string): Stats | undefined {
  try {
    return lstatSync(file);
  } catch {
    return undefined;
  }
}
