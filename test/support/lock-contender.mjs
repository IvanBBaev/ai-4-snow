// One contender of the lock stress test (test/lock-stress.test.js, B-022), a child process: after
// the parent's "go" it takes the lock `count` times, appending an `enter` line with its epoch once
// it holds the lock and an `exit` line before it releases it, to a log shared by all contenders;
// in between it renews the lock once and checks held(); a `claim` line records each epoch it claims.
// On its `victimAt`-th hold it tells the parent and waits there to be killed with SIGKILL. It
// needs only acquireLock, LockBusyError and release, so it runs against the lock before B-022 too
// (that lock has no epoch: AC 1, it fails there).
//
// argv: <lock module URL> <lock file> <log file> <id> <count> <victimAt or 0> <ttlMs>
import fs, { constants, openSync, writeSync } from "node:fs";

const [moduleUrl, file, log, id, count, victimAt, ttlMs] = process.argv.slice(2);
const { acquireLock, LockBusyError } = await import(moduleUrl);

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** Holds for about `ms` without sleeping: a sleep can last a whole timer tick (15.6 ms on Windows). */
const spin = (ms) => {
  for (const end = performance.now() + ms; performance.now() < end;);
};
// One write per line in append mode: the lines of all contenders interleave whole, in the order written.
const out = openSync(log, "a");
const record = (line) => writeSync(out, `${JSON.stringify({ ...line, id: Number(id), pid: process.pid, at: Date.now() })}\n`);

// The lock's own file calls, with each claim this process creates logged: a gap in the epochs is
// only explained by an epoch somebody claimed and gave up, and the claim files are cleaned up soon.
const lockFs = {
  ...fs,
  openSync(target, flags, mode) {
    const fd = fs.openSync(target, flags, mode);
    const claim = typeof flags === "number" && flags & constants.O_EXCL ? /\.e(\d+)$/.exec(String(target)) : null;
    if (claim) record({ t: "claim", epoch: Number(claim[1]) });
    return fd;
  },
};

await new Promise((resolve) => {
  process.once("message", resolve);
  process.send("ready");
});

for (let n = 1; n <= Number(count); n++) {
  let lock;
  while (!lock) {
    try {
      lock = acquireLock(file, { ttlMs: Number(ttlMs), fs: lockFs });
    } catch (error) {
      if (!(error instanceof LockBusyError)) throw error;
      sleep(10 + Math.floor(Math.random() * 50));
    }
  }
  const expiresAt = lock.info?.expiresAt;
  record({ t: "enter", n, epoch: lock.epoch ?? null, exp: expiresAt ? Date.parse(expiresAt) : null });
  if (n === Number(victimAt)) {
    // Holding: the parent logs the kill and sends SIGKILL; the event loop stays alive until then.
    process.send("holding");
    setInterval(() => {}, 60_000);
    await new Promise(() => {});
  }
  spin(0.5);
  // A renewal rewrites the lock file in place while the others read it; past its TTL (a stalled
  // machine) the holder lost the lock, and the log says so.
  if (typeof lock.renew === "function") {
    try {
      lock.renew();
      record({ t: "renew", n, exp: Date.parse(lock.info.expiresAt) });
    } catch (error) {
      if (error?.name !== "LockLostError") throw error;
      record({ t: "lost", n });
    }
  }
  spin(0.5);
  const heldAt = Date.now();
  record({ t: "exit", n, epoch: lock.epoch ?? null, held: typeof lock.held === "function" ? lock.held() : null, heldAt });
  lock.release();
}
process.disconnect();
