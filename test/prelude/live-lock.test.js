// FIX-195: live.json's writers read, merge and replace it under its lock, and the production flag keeps the newest read.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { acquireLock } from "../../build/lock.js";
import { LIVE_FILE, LIVE_LOCK_FILE, liveRecord, readLive, recordProduction, saveLive } from "../../build/knowledge/identity.js";
import { tempDir } from "../support/tmp.mjs";

const HOST = "dev1.example.test";
const T0 = Date.parse("2026-01-01T10:00:00Z");
const at = (seconds) => T0 + seconds * 1000;

/** The record of a wrapped run that sent at `sentAt`, read `production` and wrote at `wrote`. */
const run = (production, sentAt, wrote) => liveRecord(HOST, at(wrote), "build-1", undefined, production, at(sentAt));

test("a run that read false before a refusal read true leaves true, in either order of the writes", () => {
  for (const order of ["run first", "refusal first"]) {
    const root = tempDir("live-lock");
    const read = run("false", 1, 9);
    if (order === "run first") {
      saveLive(root, read);
      recordProduction(root, HOST, at(5));
    } else {
      recordProduction(root, HOST, at(5));
      saveLive(root, read);
    }
    assert.equal(readLive(root)?.production, "true", order);
  }
});

test("a read after the refusal still replaces true: the newest read wins", () => {
  const root = tempDir("live-lock");
  recordProduction(root, HOST, at(5));
  saveLive(root, run("false", 8, 9));
  assert.equal(readLive(root)?.production, "false");
});

test("a run that could not tell keeps a refusal written before it; a later read replaces it", () => {
  const root = tempDir("live-lock");
  recordProduction(root, HOST, at(5));
  saveLive(root, liveRecord(HOST, at(9), "build-1", undefined, undefined));
  assert.notEqual(readLive(root)?.production, "false");
  saveLive(root, run("false", 12, 13));
  assert.equal(readLive(root)?.production, "false");
});

test("a false read at the same time as the true on disk, or after a stored false with a far date, does not hold the true back", () => {
  const root = tempDir("live-lock");
  recordProduction(root, HOST, at(5));
  saveLive(root, run("false", 5, 9));
  assert.equal(readLive(root)?.production, "true", "the same millisecond: the refusal stays");
  saveLive(root, { ...run("false", 8, 9), productionAt: "9999-01-01T00:00:00.000Z" });
  assert.equal(readLive(root)?.production, "false");
  recordProduction(root, HOST, at(20));
  assert.equal(readLive(root)?.production, "true", "a true is never held back by a stored false");
});

test("a false that names no read time gives way to a true on disk", () => {
  const root = tempDir("live-lock");
  recordProduction(root, HOST, at(5));
  saveLive(root, liveRecord(HOST, at(9), "build-1", undefined, "false"));
  assert.equal(readLive(root)?.production, "true");
});

test("another instance's record is not touched by the merge", () => {
  const root = tempDir("live-lock");
  saveLive(root, liveRecord("dev2.example.test", at(2), "b2", undefined, "false", at(1)));
  recordProduction(root, HOST, at(5));
  const stored = readLive(root);
  assert.equal(stored?.host, HOST);
  assert.equal(stored?.others?.[0]?.production, "false");
});

test("a writer that cannot take the lock writes nothing, and leaves what is on disk", () => {
  const root = tempDir("live-lock");
  recordProduction(root, HOST, at(5));
  const before = readFileSync(path.join(root, LIVE_FILE), "utf8");
  const held = acquireLock(path.join(root, LIVE_LOCK_FILE));
  try {
    assert.throws(() => saveLive(root, run("false", 8, 9), { waitMs: 0 }), /nothing was written/);
    assert.throws(() => recordProduction(root, HOST, at(20), { waitMs: 0 }), /nothing was written/);
  } finally {
    held.release();
  }
  assert.equal(readFileSync(path.join(root, LIVE_FILE), "utf8"), before);
  assert.equal(readLive(root)?.production, "true");
});

test("the lock is released after a write, and no temporary file is left", () => {
  const root = tempDir("live-lock");
  saveLive(root, run("false", 1, 2));
  saveLive(root, run("true", 3, 4));
  assert.equal(existsSync(path.join(root, LIVE_LOCK_FILE)), false);
  assert.deepEqual(
    readdirSync(root).filter((name) => name.includes(".tmp")),
    [],
  );
});
