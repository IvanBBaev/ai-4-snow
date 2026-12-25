import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as nodeFs from "node:fs";
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import {
  acquireLock,
  claimFile,
  KEEP_EPOCHS,
  LOCK_GRACE_MS,
  LockBusyError,
  LockLostError,
  markFile,
  namedHolder,
  processAlive,
  removeTemp,
  retryBriefly,
  retryFs,
  takenOverText,
} from "../build/lock.js";
import { LocalIoError } from "../build/fs/errors.js";
import { heldTemp, withFaults } from "./support/file-faults.mjs";
import { tempDir } from "./support/tmp.mjs";

const lockIn = () => path.join(tempDir("ai4snow-lock-"), "inst", "lock");
const contents = (file) => JSON.parse(readFileSync(file, "utf8"));
const iso = (ms) => new Date(ms).toISOString();
/** The files beside the lock: claims (.e<n>), done marks (.r<n>) and renamed holders (.s<n>-<hex>). */
const beside = (file) =>
  readdirSync(path.dirname(file))
    .filter((name) => name.startsWith(`${path.basename(file)}.`))
    .map((name) => name.slice(path.basename(file).length + 1))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
const claim = (pid, at = Date.now()) => `${JSON.stringify({ pid, host: hostname(), at: iso(at) })}\n`;
const T0 = Date.parse("2026-01-02T03:04:05.000Z");
/** A clock the test moves. */
const clockAt = (start) => {
  const clock = { ms: start, now: () => clock.ms };
  return clock;
};

/** The pid of a process that has already exited. */
function deadPid() {
  const { pid } = spawnSync(process.execPath, ["-e", ""]);
  assert.equal(processAlive(pid), false);
  return pid;
}

test("the lock file holds pid, host, startedAt, expiresAt, epoch and token; a release keeps the epoch beside it", () => {
  const file = lockIn();
  const lock = acquireLock(file, { now: () => T0, ttlMs: 90_000 });
  const { token, ...held } = contents(file);
  assert.deepEqual(Object.keys(contents(file)), ["pid", "host", "startedAt", "expiresAt", "epoch", "token"]);
  assert.deepEqual(held, { pid: process.pid, host: hostname(), startedAt: "2026-01-02T03:04:05.000Z", expiresAt: "2026-01-02T03:05:35.000Z", epoch: 1 });
  assert.match(token, /^[0-9a-f]{32}$/);
  assert.deepEqual([lock.info, lock.epoch, lock.tookOver], [held, 1, undefined]);
  assert.deepEqual(beside(file), ["e1"]);
  lock.release();
  assert.equal(existsSync(file), false);
  assert.deepEqual(beside(file), ["e1", "r1"], "the claim keeps the epoch, the mark says it is done");
  assert.equal(lock.held(), false);
  assert.throws(() => lock.renew(), LockLostError);
  const next = acquireLock(file);
  assert.equal(next.epoch, 2, "the epoch grows by one for each new holder, across a release");
  next.release();
  assert.equal(acquireLock(file).epoch, 3);
});

test("a live lock is busy and names its holder, never its token", () => {
  const file = lockIn();
  const first = acquireLock(file);
  assert.throws(
    () => acquireLock(file),
    (error) =>
      error instanceof LockBusyError &&
      error.holder.startedAt === first.info.startedAt &&
      error.holder.pid === process.pid &&
      error.holder.epoch === 1 &&
      !("token" in error.holder),
  );
  first.release();
});

test("waitMs: a contender waits for the holder, polling, and is busy once the wait is over", () => {
  const file = lockIn();
  const first = acquireLock(file);
  const slept = [];
  assert.throws(() => acquireLock(file, { waitMs: 100, pollMs: 20, sleep: (ms) => slept.push(ms) }), LockBusyError);
  assert.equal(
    slept.reduce((sum, ms) => sum + ms, 0),
    100,
  );
  assert.ok(slept.length >= 3 && slept.every((ms) => ms >= 1 && ms <= 30), slept.join(","));
  let polls = 0;
  const second = acquireLock(file, { waitMs: 1000, sleep: () => ++polls === 2 && first.release() });
  assert.deepEqual([second.epoch, polls], [2, 2]);
  second.release();
});

test("FIX-054: a holder's lock file and its claim name its purpose, and a contender reads it; anything but a short lower-case word is dropped", () => {
  const file = lockIn();
  const purge = acquireLock(file, { purpose: "purge" });
  assert.deepEqual([contents(file).purpose, purge.info.purpose], ["purge", "purge"]);
  assert.equal(contents(claimFile(file, 1)).purpose, "purge", "a contender that meets the claim in progress reads it too");
  assert.throws(
    () => acquireLock(file),
    (error) => error instanceof LockBusyError && error.holder.purpose === "purge",
  );
  purge.release();
  // A holder that names none writes none, as every lock before FIX-054.
  const plain = acquireLock(file);
  assert.equal("purpose" in contents(file), false);
  assert.throws(
    () => acquireLock(file),
    (error) => error instanceof LockBusyError && !("purpose" in error.holder),
  );
  plain.release();
  const unnamed = acquireLock(file, { purpose: "Purge now" });
  assert.equal("purpose" in contents(file), false, "a purpose that is no short lower-case word is not written");
  unnamed.release();
  for (const purpose of ["Purge", "purge now", "purge\u001b[31m", "", 5, "x".repeat(40)]) {
    const now = Date.now();
    writeFileSync(
      file,
      JSON.stringify({ pid: process.pid, host: hostname(), startedAt: iso(now), expiresAt: iso(now + 60_000), epoch: 9, token: "t", purpose }),
    );
    assert.throws(
      () => acquireLock(file),
      (error) => error instanceof LockBusyError && !("purpose" in error.holder),
      String(purpose),
    );
    assert.equal("purpose" in namedHolder({ pid: 1, host: "h", startedAt: iso(T0), purpose }), false, String(purpose));
  }
});

test("FIX-054: waitsFor: a contender waits only for the holders it names, and is busy at once for any other", () => {
  const file = lockIn();
  const slept = [];
  const forPurge = { waitMs: 100, pollMs: 20, sleep: (ms) => slept.push(ms), waitsFor: (holder) => holder.purpose === "purge" };
  const purge = acquireLock(file, { purpose: "purge" });
  assert.throws(
    () => acquireLock(file, forPurge),
    (error) => error instanceof LockBusyError && error.holder.purpose === "purge",
  );
  assert.equal(
    slept.reduce((sum, ms) => sum + ms, 0),
    100,
    "it waited the whole wait for the purge",
  );
  purge.release();
  const discover = acquireLock(file, { purpose: "discover" });
  slept.length = 0;
  assert.throws(
    () => acquireLock(file, forPurge),
    (error) => error instanceof LockBusyError && error.holder.purpose === "discover",
  );
  assert.deepEqual(slept, [], "never waits for another holder");
  discover.release();
  // A purge that hands the lock on to a discover meanwhile: busy at the next try, without waiting on.
  const second = acquireLock(file, { purpose: "purge" });
  let next;
  const handOver = (ms) => {
    slept.push(ms);
    if (next) return;
    second.release();
    next = acquireLock(file, { purpose: "discover" });
  };
  assert.throws(
    () => acquireLock(file, { ...forPurge, sleep: handOver }),
    (error) => error instanceof LockBusyError && error.holder.purpose === "discover",
  );
  assert.equal(slept.length, 1);
  next.release();
});

test("FIX-054: a claim in progress names its claimant's purpose: a contender reads it and waits for it as for a holder; any other text in it is dropped", () => {
  const file = lockIn();
  mkdirSync(path.dirname(file), { recursive: true });
  // A purge between its claim of epoch 1 and its lock file; its process lives (this test's parent).
  const claimed = (purpose) => writeFileSync(claimFile(file, 1), `${JSON.stringify({ pid: process.ppid, host: hostname(), at: iso(Date.now()), purpose })}\n`);
  claimed("purge");
  const slept = [];
  assert.throws(
    () => acquireLock(file, { waitMs: 100, pollMs: 20, sleep: (ms) => slept.push(ms), waitsFor: (holder) => holder.purpose === "purge" }),
    (error) => error instanceof LockBusyError && error.holder.purpose === "purge" && error.holder.pid === process.ppid,
  );
  assert.equal(
    slept.reduce((sum, ms) => sum + ms, 0),
    100,
    "it waited for the purge's claim",
  );
  for (const purpose of ["Purge", "purge now", "purge\u001b[31m", "x".repeat(40), 5]) {
    claimed(purpose);
    assert.throws(
      () => acquireLock(file),
      (error) => error instanceof LockBusyError && !("purpose" in error.holder),
      String(purpose),
    );
  }
  assert.equal(existsSync(file), false, "no contender went past the claim");
});

test("a lock whose process is gone on this host is taken over as the next epoch, once", () => {
  const file = lockIn();
  acquireLock(file).release();
  // The holder of epoch 2 died while it held the lock: its claim and its lock file stay.
  const dead = acquireLock(file, { pid: deadPid() });
  const lock = acquireLock(file);
  assert.deepEqual(lock.tookOver, dead.info);
  assert.deepEqual([lock.epoch, contents(file).pid], [3, process.pid]);
  assert.throws(() => acquireLock(file), LockBusyError, "the next contender finds the new holder");
  assert.deepEqual(beside(file), ["e1", "e2", "e3", "r1"], "the dead holder's file, renamed by the take-over, is gone");
  lock.release();
});

test("AC 2: a holder past its TTL is taken over once; its held() turns false and its fenced write (renew) is refused", () => {
  const file = lockIn();
  const clock = clockAt(T0);
  const first = acquireLock(file, { now: clock.now, ttlMs: 1000 });
  // Another process on this host: the first holder's process is alive, only its TTL can pass.
  const other = (pid) => ({ now: clock.now, pid, isAlive: () => true });
  clock.ms = T0 + 999;
  assert.throws(() => acquireLock(file, other(4242)), LockBusyError);
  assert.equal(first.held(), true);
  clock.ms = T0 + 1000;
  assert.equal(first.held(), false, "past its TTL the holder no longer holds");
  const second = acquireLock(file, other(4242));
  assert.deepEqual([second.epoch, second.tookOver.epoch, second.tookOver.pid], [2, 1, process.pid]);
  assert.throws(() => acquireLock(file, other(4343)), LockBusyError, "taken over once");
  assert.throws(
    () => first.renew(),
    (error) => error instanceof LockLostError && error.epoch === 1 && error.holder.pid === 4242 && error.holder.epoch === 2,
  );
  first.release();
  assert.equal(second.held(), true, "the old holder's release leaves the new holder's lock alone");
  assert.equal(contents(file).epoch, 2);
  second.release();
});

test("AC 2: a renewing holder keeps the lock past its first TTL", () => {
  const file = lockIn();
  const clock = clockAt(T0);
  const holder = acquireLock(file, { now: clock.now, ttlMs: 1000 });
  const { token } = contents(file);
  clock.ms = T0 + 600;
  holder.renew();
  assert.deepEqual(contents(file), { ...holder.info, expiresAt: iso(T0 + 1600), token });
  clock.ms = T0 + 1200;
  assert.throws(() => acquireLock(file, { now: clock.now, pid: 4242, isAlive: () => true }), LockBusyError);
  assert.equal(holder.held(), true);
  clock.ms = T0 + 1600;
  assert.equal(acquireLock(file, { now: clock.now, pid: 4242, isAlive: () => true }).tookOver.epoch, 1);
});

test("a renewal that loses the race to a take-over writes nothing into the new holder's file", () => {
  const file = lockIn();
  const { O_RDWR } = nodeFs.constants;
  let next;
  // The take-over lands between the renewal's open and its write: its fd names the renamed file.
  const racing = {
    ...nodeFs,
    openSync: (name, flags, mode) => {
      const fd = nodeFs.openSync(name, flags, mode);
      if (name === file && (flags & O_RDWR) === O_RDWR && !next) next = acquireLock(file, { now: () => T0 + 5000, pid: 4242, isAlive: () => true });
      return fd;
    },
  };
  const holder = acquireLock(file, { now: () => T0, ttlMs: 1000, fs: racing });
  const before = readFileSync(file, "utf8");
  assert.throws(
    () => holder.renew(),
    (error) => error instanceof LockLostError && error.holder.pid === 4242,
  );
  assert.notEqual(readFileSync(file, "utf8"), before);
  assert.deepEqual(contents(file), { ...next.info, token: contents(file).token });
  assert.equal(next.held(), true);
  assert.equal(holder.held(), false);
});

test("AC 4: a contender paused after judging epoch n stale finds epoch n + 1 claimed, renames nothing, and the new holder keeps the lock", () => {
  const file = lockIn();
  acquireLock(file, { pid: deadPid() }); // epoch 1: its holder died while it held the lock
  const judged = [];
  let taker;
  let takerFile;
  const paused = () =>
    acquireLock(file, {
      afterJudging: (judgement) => {
        judged.push(judgement);
        if (taker) return;
        // While this contender is paused, another one takes the stale lock over as epoch 2.
        taker = acquireLock(file);
        takerFile = { ino: statSync(file).ino, text: readFileSync(file, "utf8") };
      },
    });
  assert.throws(paused, (error) => error instanceof LockBusyError && error.holder.epoch === 2);
  assert.deepEqual(
    judged.map(({ epoch, stale }) => [epoch, stale]),
    [[1, true]],
  );
  assert.deepEqual([taker.epoch, taker.tookOver.epoch], [2, 1]);
  assert.equal(taker.held(), true, "the new holder still holds the lock");
  assert.deepEqual({ ino: statSync(file).ino, text: readFileSync(file, "utf8") }, takerFile, "the paused contender renamed nothing");
  assert.deepEqual(beside(file), ["e1", "e2"], "and claimed nothing");
  taker.release();
});

test("a claim whose process is gone is passed over; a live claim is busy until it is marked done or older than the grace", () => {
  const file = lockIn();
  acquireLock(file).release();
  writeFileSync(claimFile(file, 2), claim(deadPid()));
  const passed = acquireLock(file);
  assert.equal(passed.epoch, 3, "the dead claimant's epoch 2 is passed over");
  passed.release();
  // A live claimant of epoch 4 that has not created the lock yet: it is acting.
  writeFileSync(claimFile(file, 4), claim(process.ppid));
  assert.throws(
    () => acquireLock(file),
    (error) => error instanceof LockBusyError && error.holder.pid === process.ppid,
  );
  const later = Date.now() + LOCK_GRACE_MS + 1000;
  const old = acquireLock(file, { now: () => later });
  assert.equal(old.epoch, 5, "a claim older than the grace is passed over");
  old.release();
  writeFileSync(claimFile(file, 6), claim(process.ppid));
  writeFileSync(markFile(file, 6), claim(process.ppid));
  assert.equal(acquireLock(file).epoch, 7, "a claim marked done is passed over at once");
});

test("a claim that cannot be read is busy, its holder unknown, while it is fresh (being written), and passed over once old", () => {
  for (const text of ["", '{"pid":', '{"pid":"1"}']) {
    const file = lockIn();
    acquireLock(file).release();
    writeFileSync(claimFile(file, 2), text);
    assert.throws(
      () => acquireLock(file),
      (error) => error instanceof LockBusyError && error.holder.pid === 0,
      text,
    );
    const old = new Date(Date.now() - 60_000);
    utimesSync(claimFile(file, 2), old, old);
    assert.equal(acquireLock(file).epoch, 3, text);
  }
});

test("a contender whose claimed epoch was cleaned up while it paused finds the newer claims, gives it up and takes the next", () => {
  const file = lockIn();
  acquireLock(file).release();
  const judged = [];
  const late = acquireLock(file, {
    afterJudging: ({ epoch }) => {
      judged.push(epoch);
      // Paused at epoch 1 while KEEP_EPOCHS + 1 others come and go: the claim of epoch 2 is removed.
      if (judged.length === 1) for (let i = 0; i <= KEEP_EPOCHS; i++) acquireLock(file).release();
    },
  });
  const newest = KEEP_EPOCHS + 2;
  assert.deepEqual(judged, [1, newest], "it read again after it found the newer claims");
  assert.equal(late.epoch, newest + 1);
  late.release();
});

test("the files beside a lock stay bounded: the claims and marks of the last KEEP_EPOCHS epochs, after take-overs and claims given up", () => {
  const file = lockIn();
  const dead = deadPid();
  const newestClaim = () => Math.max(0, ...beside(file).map((name) => (name[0] === "e" ? Number(name.slice(1)) : 0)));
  for (let i = 1; i <= 60; i++) {
    if (i % 7 === 0)
      acquireLock(file, { pid: dead }); // dies holding it: the next one takes it over
    else {
      // A claimant that died before it created the lock: the next one passes its claim over.
      if (i % 11 === 0) writeFileSync(claimFile(file, newestClaim() + 1), claim(dead));
      acquireLock(file).release();
    }
    assert.ok(beside(file).length <= 2 * KEEP_EPOCHS, `${i}: ${beside(file).join(" ")}`);
  }
  assert.ok(
    beside(file).every((name) => /^[er]\d+$/.test(name)),
    beside(file).join(" "),
  );
  const newest = acquireLock(file).epoch;
  assert.deepEqual(
    beside(file).filter((name) => name[0] === "e"),
    Array.from({ length: KEEP_EPOCHS }, (_, i) => `e${newest - KEEP_EPOCHS + 1 + i}`),
  );
});

test("an epoch past the largest one the claims can name fails closed", () => {
  const file = lockIn();
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(claimFile(file, 999_999_999_999_999), claim(deadPid()));
  assert.throws(
    () => acquireLock(file),
    (error) => error instanceof LocalIoError && error.code === "EOVERFLOW",
  );
});

test("a lock written before B-022 (no expiresAt or epoch) expires 2 hours after its start, as it did", () => {
  const file = lockIn();
  mkdirSync(path.dirname(file), { recursive: true });
  const now = Date.now();
  writeFileSync(file, JSON.stringify({ pid: process.pid, host: hostname(), startedAt: iso(now - 2 * 60 * 60_000 - 1000) }));
  const lock = acquireLock(file, { now: () => now, pid: process.pid + 1 });
  assert.deepEqual([lock.epoch, lock.tookOver.expiresAt], [1, undefined]);
  lock.release();
  writeFileSync(file, JSON.stringify({ pid: process.pid, host: hostname(), startedAt: iso(now - 2 * 60 * 60_000 + 60_000) }));
  assert.throws(() => acquireLock(file, { now: () => now, pid: process.pid + 1 }), LockBusyError);
});

test("a dead pid on another host is not judged; only the TTL makes that lock stale", () => {
  const file = lockIn();
  acquireLock(file, { host: "other-host", pid: 999_999, now: () => T0, ttlMs: 1000 });
  assert.throws(() => acquireLock(file, { isAlive: () => false, now: () => T0 + 999 }), LockBusyError);
  assert.equal(acquireLock(file, { isAlive: () => false, now: () => T0 + 1000 }).tookOver.host, "other-host");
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
  const other = { pid: 4242, host: hostname(), startedAt: iso(Date.now()), expiresAt: iso(Date.now() + 60_000), epoch: 2, token: "c".repeat(32) };
  writeFileSync(file, JSON.stringify(other));
  assert.equal(lock.held(), false);
  lock.release();
  assert.deepEqual(contents(file), other);
});

test("a failed rename while taking over leaves the stale holder in place, gives the claim up and is a LocalIoError with a relative path", () => {
  const file = lockIn();
  const stale = acquireLock(file, { pid: deadPid() });
  const failing = {
    ...nodeFs,
    renameSync: () => {
      throw Object.assign(new Error("EIO: i/o error, rename"), { code: "EIO" });
    },
  };
  const root = path.dirname(path.dirname(file));
  assert.throws(
    () => acquireLock(file, { fs: failing, root }),
    (error) => error instanceof LocalIoError && error.code === "EIO" && error.path === "inst/lock" && !error.message.includes(root),
  );
  assert.equal(contents(file).epoch, stale.epoch, "the stale holder is still there");
  assert.deepEqual(beside(file), ["e1", "e2", "r2"], "the claim of epoch 2 is marked done");
  assert.equal(acquireLock(file).epoch, 3);
});

test("a renamed file that is not the holder judged stale is put back, and the claim is given up", () => {
  const file = lockIn();
  acquireLock(file, { pid: deadPid() });
  const live = `${JSON.stringify({ pid: process.ppid, host: hostname(), startedAt: iso(Date.now()), expiresAt: iso(Date.now() + 60_000), epoch: 1, token: "d".repeat(32) })}\n`;
  let swapped = false;
  const swapping = {
    ...nodeFs,
    renameSync: (from, to) => {
      // Between the judgement and the rename, a live holder's file took the dead one's place.
      if (from === file && !swapped) {
        swapped = true;
        nodeFs.unlinkSync(file);
        nodeFs.writeFileSync(file, live);
      }
      nodeFs.renameSync(from, to);
    },
  };
  assert.throws(() => acquireLock(file, { fs: swapping }), LockBusyError);
  assert.equal(readFileSync(file, "utf8"), live, "the live holder's file is back");
  assert.deepEqual(beside(file), ["e1", "e2", "r2"], "nothing is left under a renamed name, and epoch 2 is given up");
});

test("a link, a folder, a FIFO or a file with another hard link at the lock path is refused, never read through or written", () => {
  const dir = tempDir("ai4snow-lock-");
  const root = dir;
  const victim = path.join(dir, "victim.txt");
  writeFileSync(victim, "not a lock\n");
  const refused = (name, code) => (error) => error instanceof LocalIoError && error.code === code && error.path === name;
  mkdirSync(path.join(dir, "folder"));
  assert.throws(() => acquireLock(path.join(dir, "folder"), { root }), refused("folder", "EISDIR"));
  linkSync(victim, path.join(dir, "hard"));
  assert.throws(() => acquireLock(path.join(dir, "hard"), { root }), refused("hard", "EMLINK"));
  if (process.platform !== "win32") {
    symlinkSync(victim, path.join(dir, "link"));
    assert.throws(() => acquireLock(path.join(dir, "link"), { root }), refused("link", "ELOOP"));
    execFileSync("mkfifo", [path.join(dir, "fifo")]);
    assert.throws(() => acquireLock(path.join(dir, "fifo"), { root }), refused("fifo", "EISDIR"));
  }
  assert.equal(readFileSync(victim, "utf8"), "not a lock\n");
  assert.deepEqual(readdirSync(dir).sort(), process.platform === "win32" ? ["folder", "hard", "victim.txt"] : ["fifo", "folder", "hard", "link", "victim.txt"]);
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

test("FIX-322: retryBriefly waits 750 ms at most, then throws the operation's own error; removeTemp never throws and says whether the file is gone", () => {
  const dir = tempDir("ai4snow-brief-");
  const file = path.join(dir, "x.tmp");
  writeFileSync(file, "x");
  for (const code of ["EPERM", "EBUSY"])
    withFaults({ platform: "win32", remove: heldTemp(code) }, ({ waits, tries }) => {
      assert.throws(() => retryBriefly(() => unlinkSync(file)), { code });
      assert.deepEqual([waits, tries.remove], [[50, 100, 200, 400], 5]);
      assert.equal(removeTemp(file), false);
    });
  withFaults({ platform: "linux", remove: heldTemp("EPERM") }, ({ waits, tries }) => {
    assert.equal(removeTemp(file), false);
    assert.deepEqual([waits, tries.remove], [[], 1], "once, without a wait");
  });
  withFaults({ platform: "win32", remove: heldTemp("EBUSY", 4) }, () => assert.equal(removeTemp(file), true));
  assert.equal(existsSync(file), false);
  assert.equal(removeTemp(file), true, "gone already");
});

test("FIX-076: a lock's messages name its holder only in the form this CLI writes: the file may hold any text", () => {
  const good = { pid: 12, host: "build-7.example", startedAt: "2026-01-02T03:04:05.000Z" };
  assert.deepEqual(namedHolder({ ...good, epoch: 3 }), good);
  assert.deepEqual(namedHolder(undefined), {});
  assert.equal(new LockBusyError("lock", good).message, "locked since 2026-01-02T03:04:05.000Z by process 12 on build-7.example");
  assert.equal(
    new LockLostError("lock", 1, good).message,
    "the lock of epoch 1 was taken over by process 12 on build-7.example, started 2026-01-02T03:04:05.000Z",
  );
  assert.equal(takenOverText(good), " started 2026-01-02T03:04:05.000Z (process 12 on build-7.example)");
  for (const pid of [0, -1, 1.5, "12", NaN]) assert.equal("pid" in namedHolder({ ...good, pid }), false, String(pid));
  for (const text of ["planted text", "2026-01-01 (planted text)", "planted\ntext", "", 5]) {
    const holder = { pid: 0, host: text, startedAt: text };
    assert.deepEqual(namedHolder(holder), {}, String(text));
    assert.equal(new LockBusyError("lock", holder).message, "locked by another process");
    assert.equal(new LockLostError("lock", 1, holder).message, "the lock of epoch 1 was taken over by another process");
    assert.equal(takenOverText(holder), " (another process)");
  }
});
