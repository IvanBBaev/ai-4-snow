import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { acquireLock, LockBusyError, processAlive, retryFs, STALE_LOCK_MS } from "../build/lock.js";
import { tempDir } from "./support/tmp.mjs";

const lockIn = () => path.join(tempDir("ai4snow-lock-"), "inst", "lock");
const holder = (file, info) => writeFileSync(file, JSON.stringify(info));

/** The pid of a process that has already exited. */
function deadPid() {
  const { pid } = spawnSync(process.execPath, ["-e", ""]);
  assert.equal(processAlive(pid), false);
  return pid;
}

test("the lock file holds pid, host and startedAt; release removes it", () => {
  const file = lockIn();
  const lock = acquireLock(file, { now: () => Date.parse("2026-01-02T03:04:05.000Z") });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { pid: process.pid, host: hostname(), startedAt: "2026-01-02T03:04:05.000Z" });
  assert.equal(lock.tookOver, undefined);
  lock.release();
  assert.equal(existsSync(file), false);
  acquireLock(file).release();
});

test("a live lock is busy and names the holder's startedAt", () => {
  const file = lockIn();
  const first = acquireLock(file);
  assert.throws(
    () => acquireLock(file),
    (error) => error instanceof LockBusyError && error.holder.startedAt === first.info.startedAt && error.holder.pid === process.pid,
  );
  first.release();
});

test("a lock whose process is gone is taken over", () => {
  const file = lockIn();
  acquireLock(file).release();
  const stale = { pid: deadPid(), host: hostname(), startedAt: new Date().toISOString() };
  holder(file, stale);
  const lock = acquireLock(file);
  assert.deepEqual(lock.tookOver, stale);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).pid, process.pid);
  lock.release();
});

test("a lock older than 2 hours is taken over even when its process lives", () => {
  const file = lockIn();
  acquireLock(file).release();
  const now = Date.now();
  holder(file, { pid: process.pid, host: hostname(), startedAt: new Date(now - STALE_LOCK_MS - 1000).toISOString() });
  assert.ok(acquireLock(file, { now: () => now, pid: process.pid + 1 }).tookOver);
  holder(file, { pid: process.pid, host: hostname(), startedAt: new Date(now - STALE_LOCK_MS + 60_000).toISOString() });
  assert.throws(() => acquireLock(file, { now: () => now, pid: process.pid + 1 }), LockBusyError);
});

test("a dead pid on another host is not judged; only the age makes that lock stale", () => {
  const file = lockIn();
  acquireLock(file).release();
  holder(file, { pid: 999999, host: "other-host", startedAt: new Date().toISOString() });
  assert.throws(() => acquireLock(file, { isAlive: () => false }), LockBusyError);
});

test("an unreadable lock is busy while it is fresh (being written) and stale once old", () => {
  const file = lockIn();
  acquireLock(file).release();
  writeFileSync(file, "");
  assert.throws(() => acquireLock(file), LockBusyError);
  const old = new Date(Date.now() - 60_000);
  utimesSync(file, old, old);
  assert.ok(acquireLock(file).tookOver);
});

test("release leaves a lock alone once another process took it over", () => {
  const file = lockIn();
  const lock = acquireLock(file);
  const other = { pid: 4242, host: hostname(), startedAt: new Date().toISOString() };
  holder(file, other);
  lock.release();
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), other);
});

const failing = (codes) => {
  const errors = codes.map((code) => Object.assign(new Error(code), { code }));
  let calls = 0;
  return {
    fn: () => {
      calls++;
      const error = errors.shift();
      if (error) throw error;
      return "done";
    },
    calls: () => calls,
  };
};

test("retryFs retries Windows handle errors with exponential backoff, then succeeds", () => {
  const slept = [];
  const op = failing(["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"]);
  assert.equal(retryFs(op.fn, { platform: "win32", sleep: (ms) => slept.push(ms) }), "done");
  assert.deepEqual(slept, [50, 100, 200, 400]);
  assert.equal(op.calls(), 5);
});

test("retryFs gives up after about 10 s, and never retries other errors or other platforms", () => {
  const slept = [];
  const always = {
    fn: () => {
      throw Object.assign(new Error("busy"), { code: "EBUSY" });
    },
  };
  assert.throws(() => retryFs(always.fn, { platform: "win32", sleep: (ms) => slept.push(ms) }), /busy/);
  assert.ok(slept.reduce((a, b) => a + b, 0) <= 10_000);
  assert.ok(slept.length >= 7);
  for (const [platform, code] of [
    ["win32", "ENOENT"],
    ["linux", "EBUSY"],
    ["darwin", "EPERM"],
  ]) {
    const op = failing([code]);
    assert.throws(() => retryFs(op.fn, { platform, sleep: () => assert.fail("no sleep") }), new RegExp(code));
    assert.equal(op.calls(), 1);
  }
});
