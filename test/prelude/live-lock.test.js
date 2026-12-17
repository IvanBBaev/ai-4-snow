// FIX-195: live.json's writers read, merge and replace it under its lock, and the production flag keeps the newest read.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { acquireLock } from "../../build/lock.js";
import { LIVE_FILE, LIVE_LOCK_FILE, liveFor, liveRecord, readLive, recordProduction, saveLive } from "../../build/knowledge/identity.js";
import { rawProductionRefusal } from "../../build/raw-gate.js";
import { tempDir } from "../support/tmp.mjs";

const HOST = "dev1.example.test";
const T0 = Date.parse("2026-01-01T10:00:00Z");
const at = (seconds) => T0 + seconds * 1000;
const marks = (root) => readdirSync(root).filter((name) => name.startsWith("live.json.mark-"));
/** Runs `body` with live.json's lock held by another run, writers waiting no time. */
const locked = (root, body) => {
  const held = acquireLock(path.join(root, LIVE_LOCK_FILE));
  try {
    body({ waitMs: 0 });
  } finally {
    held.release();
  }
};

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

test("B-330: a record that read no flag keeps the stored one with its read time: a true always, a false only of the same instance", () => {
  const discovered = liveRecord(HOST, at(20), "build-1", { instanceName: "dev1", instanceId: "id-1" });
  for (const [production, identity, readAt, kept] of [
    ["false", { instanceName: "dev1", instanceId: "id-1" }, at(1), "false"],
    ["false", { instanceName: " DEV1", instanceId: "ID-1 " }, at(1), "false"],
    // FIX-221: only the same instance_id shows the same instance, so a record without one keeps no false.
    ["false", { instanceName: " DEV1" }, at(1), undefined],
    ["false", undefined, undefined, undefined],
    ["false", { instanceName: "dev1-clone", instanceId: "id-1" }, at(1), undefined],
    ["false", { instanceName: "dev1", instanceId: "id-2" }, at(1), undefined],
    ["true", { instanceName: "dev1-clone", instanceId: "id-2" }, at(1), "true"],
  ]) {
    const root = tempDir("live-lock");
    saveLive(root, liveRecord(HOST, at(9), "build-1", identity, production, readAt));
    saveLive(root, discovered, undefined, true);
    const { instanceName, at: written, production: flag, productionAt } = readLive(root);
    const when = kept && new Date(readAt ?? at(9)).toISOString();
    assert.deepEqual([instanceName, written, flag, productionAt], ["dev1", discovered.at, kept, when || undefined], JSON.stringify(identity));
  }
  const root = tempDir("live-lock");
  saveLive(root, run("false", 1, 9));
  saveLive(root, discovered);
  assert.equal(readLive(root)?.production, undefined, "without keepProduction it is a run that could not tell");
});

test("B-330: a carried flag keeps the time its read was answered, and a discover's record leaves no mark on a busy lock (FIX-211)", () => {
  const discovered = liveRecord(HOST, at(20), "build-1", { instanceName: "dev1", instanceId: "id-1" });
  // A true whose request left at 1 and whose answer came at 9, carried by an unchanged discover: a false whose request left
  // at 5, before that answer, gives way to it.
  const root = tempDir("live-lock");
  saveLive(root, run("true", 1, 9));
  saveLive(root, discovered, undefined, true);
  saveLive(root, run("false", 5, 30));
  assert.equal(readLive(root)?.production, "true");
  // A record that read no flag has no read to leave as a mark: on a busy lock it writes nothing at all.
  const busy = tempDir("live-lock");
  saveLive(busy, run("false", 1, 9));
  locked(busy, (lock) => assert.throws(() => saveLive(busy, discovered, lock, true), /nothing was written/));
  assert.deepEqual(marks(busy), []);
  assert.equal(readLive(busy)?.production, "false");
});

test("a writer that cannot take the lock writes nothing, and leaves what is on disk", () => {
  const root = tempDir("live-lock");
  recordProduction(root, HOST, at(5));
  const before = readFileSync(path.join(root, LIVE_FILE), "utf8");
  const held = acquireLock(path.join(root, LIVE_LOCK_FILE));
  try {
    assert.throws(() => saveLive(root, run("false", 8, 9), { waitMs: 0 }), /nothing was written/);
    assert.deepEqual(marks(root), [], "a false read leaves no mark");
    assert.throws(() => recordProduction(root, HOST, at(20), { waitMs: 0 }), /left as a mark/);
  } finally {
    held.release();
  }
  assert.equal(readFileSync(path.join(root, LIVE_FILE), "utf8"), before, "live.json is as it was");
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

const raw = (root) => rawProductionRefusal(readLive(root), HOST, "dev")?.details?.precondition?.kind;

test("FIX-211: a true or an unknown read under a held lock leaves a mark that --raw honors, and the next locked writer merges and removes it", () => {
  for (const read of ["true", undefined]) {
    const root = tempDir("live-lock");
    saveLive(root, run("false", 1, 2));
    assert.equal(raw(root), undefined);
    locked(root, (lock) => assert.throws(() => saveLive(root, run(read, 3, 4), lock), /left as a mark/));
    assert.equal(marks(root).length, 1, String(read));
    assert.equal(JSON.parse(readFileSync(path.join(root, LIVE_FILE), "utf8")).production, "false", "live.json is as it was");
    assert.equal(raw(root), read === "true" ? "production" : "production-unknown", String(read));
    saveLive(root, run("false", 9, 10));
    assert.deepEqual(marks(root), []);
    assert.equal(readLive(root)?.production, "false", "a false whose request left after the answer replaces the read");
  }
});

test("FIX-211: a mark of a refusal, and a mark nobody can read, refuse --raw; a mark of another host does not", () => {
  const root = tempDir("live-lock");
  saveLive(root, run("false", 1, 2));
  locked(root, (lock) => assert.throws(() => recordProduction(root, HOST, at(5), lock), /left as a mark/));
  assert.equal(raw(root), "production");
  saveLive(root, run("false", 9, 10));
  assert.equal(raw(root), undefined);
  writeFileSync(path.join(root, "live.json.mark-0123456789abcdef"), "{ not json");
  assert.equal(raw(root), "production-unknown");
  saveLive(root, run("false", 12, 13));
  assert.equal(raw(root), undefined, "the unreadable mark was merged as unknown, and the later false replaced it");
  assert.deepEqual(marks(root), []);
  locked(root, (lock) => assert.throws(() => recordProduction(root, "dev2.example.test", at(20), lock), /left as a mark/));
  assert.equal(raw(root), undefined);
  assert.equal(liveFor(readLive(root), "dev2.example.test")?.production, "true");
});

test("FIX-211: a false whose request left before the true's answer arrived gives way, in the live file and in a mark", () => {
  // The true was sent at 1 and answered at 6; the false was sent at 3 and answered at 8: the true is the later answer to hold.
  const root = tempDir("live-lock");
  saveLive(root, liveRecord(HOST, at(6), "build-1", undefined, "true", at(1)));
  saveLive(root, liveRecord(HOST, at(8), "build-1", undefined, "false", at(3)));
  assert.equal(readLive(root)?.production, "true");
  saveLive(root, liveRecord(HOST, at(12), "build-1", undefined, "false", at(7)));
  assert.equal(readLive(root)?.production, "false", "sent after the answer");

  const other = tempDir("live-lock");
  saveLive(other, run("false", 0, 1));
  locked(other, (lock) => assert.throws(() => saveLive(other, liveRecord(HOST, at(6), "build-1", undefined, "true", at(1)), lock), /left as a mark/));
  saveLive(other, liveRecord(HOST, at(8), "build-1", undefined, "false", at(3)));
  assert.equal(readLive(other)?.production, "true");
  assert.deepEqual(marks(other), []);
});

test("FIX-211: a false sent and answered before an unknown read does not replace the unknown, and its mark is kept until merged", () => {
  const root = tempDir("live-lock");
  saveLive(root, run("false", 0, 1));
  locked(root, (lock) => assert.throws(() => saveLive(root, liveRecord(HOST, at(50), "build-1", undefined, undefined), lock), /left as a mark/));
  assert.equal(raw(root), "production-unknown");
  saveLive(root, liveRecord(HOST, at(35), "build-1", undefined, "false", at(30)));
  assert.equal(raw(root), "production-unknown", "the stale false gave way");
  assert.deepEqual(marks(root), []);
});

test("FIX-211: a folder that cannot be listed reads every record as unknown", { skip: process.platform === "win32" || process.getuid?.() === 0 }, () => {
  const root = tempDir("live-lock");
  saveLive(root, run("false", 0, 1));
  assert.equal(raw(root), undefined);
  chmodSync(root, 0o300);
  try {
    assert.equal(raw(root), "production-unknown");
  } finally {
    chmodSync(root, 0o700);
  }
});
