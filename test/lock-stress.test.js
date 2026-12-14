// B-022 (LOCK-V2), AC 1: 50 child processes contend for one lock for more than 1,000 acquisitions,
// a tenth of them killed with SIGKILL while they hold it. Every holder logs `enter` and `exit` with
// its epoch to one shared file (and renews the lock in between), and the parent logs each kill
// before it sends it. The log must show one holder at a time, through the forced take-overs, and
// epochs that grow by one per holder; the files beside the lock stay bounded. It runs in every
// `npm test` on every leg, within 30 s on CI, and is never skipped or quarantined (CONTRIBUTING).
import { test } from "node:test";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { appendFileSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
// A namespace import: the test also runs against the lock before B-022, which has no KEEP_EPOCHS.
import * as lockExports from "../build/lock.js";
import { budgetMs, uninstrumentedEnv } from "./support/timing.mjs";
import { tempDir } from "./support/tmp.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const contender = path.join(root, "test", "support", "lock-contender.mjs");
const lockModule = pathToFileURL(path.join(root, "build", "lock.js")).href;

const CONTENDERS = 50;
/** A tenth of the contenders, each killed while it holds the lock, at its 3rd, 7th, … acquisition. */
const VICTIMS = new Map([5, 15, 25, 35, 45].map((id, i) => [id, 3 + 4 * i]));
const ACQUISITIONS = 23;
/** Far longer than a hold: a living holder keeps the lock, and a killed one is taken over because its process is gone. */
const TTL_MS = 5_000;
/**
 * CI's limit: B-022 asks for 30 s on an idle runner, and a loaded one (FIX-056) runs the same work several times
 * slower. The test is bounded by its work (a fixed number of acquisitions and kills, every killed holder taken over),
 * so this only catches a lock that stops making progress, not a busy machine.
 */
const BUDGET_MS = budgetMs(30_000) * 4;
/** The contender that starts only after every victim was killed, so a killed holder always has a successor to take its lock over. */
const TAIL = CONTENDERS - 1;
/** A lock that stops making progress (a killed holder nobody takes over) leaves the log unchanged this long; a busy machine still appends. */
const STALL_MS = 60_000;
/** Only a hang stops the test elsewhere: a developer machine that scans every new file is far slower. */
const HANG_MS = 15 * 60_000;

/**
 * Reads the shared log in its order. An `enter` while the holder before it has neither left nor
 * been killed, and its TTL has not passed, is an overlap; so is a holder whose held() was still
 * true after the next holder had entered. Epochs must grow, by one per holder; a gap is allowed
 * only for an epoch the log shows was claimed (and given up or passed over, as LOCK-V2 allows).
 */
function judge(lines) {
  const holders = new Map();
  const order = [];
  const overlaps = [];
  let current;
  for (const line of lines) {
    const key = `${line.id}:${line.n}`;
    const holder = holders.get(key);
    if (line.t === "kill" && holder) holder.killed = true;
    else if (line.t === "renew" && holder) holder.exp = line.exp;
    else if (line.t === "enter") {
      if (current && !current.exited && !current.killed && !(typeof current.exp === "number" && line.at >= current.exp)) {
        overlaps.push(`${key} (epoch ${line.epoch}) entered while ${current.id}:${current.n} (epoch ${current.epoch}) held the lock`);
      }
      current = { ...line, exited: false, killed: false };
      holders.set(key, current);
      order.push(current);
    } else if (line.t === "exit" && holder) {
      holder.exited = true;
      if (holder !== current && line.held === true && line.heldAt > current.at) {
        overlaps.push(`${key} still held the lock after ${current.id}:${current.n} entered`);
      }
    }
  }
  const epochs = order.map((holder) => holder.epoch);
  const claimed = new Set(lines.filter((line) => line.t === "claim").map((line) => line.epoch));
  return {
    acquisitions: order.length,
    overlaps,
    notIncreasing: epochs.filter((epoch, i) => !Number.isSafeInteger(epoch) || (i > 0 && !(epoch > epochs[i - 1]))),
    gaps: epochs.filter((epoch, i) => {
      if (i === 0 || epoch <= epochs[i - 1]) return false;
      for (let skipped = epochs[i - 1] + 1; skipped < epoch; skipped++) if (!claimed.has(skipped)) return true;
      return false;
    }),
    first: epochs[0],
    forced: order.filter((_holder, i) => i > 0 && order[i - 1].killed).length,
  };
}

test(
  "50 processes, over 1,000 acquisitions, a tenth killed while holding: one holder at a time, epochs up by one each",
  { timeout: HANG_MS + 60_000 },
  async (t) => {
    const started = Date.now();
    const dir = tempDir("ai4snow-lock-stress-");
    const file = path.join(dir, "lock");
    const log = path.join(dir, "holders.jsonl");
    const children = [];
    let ready = 0;
    let killed = 0;
    let hang;
    let watch;
    let fail;
    const failed = new Promise((_resolve, reject) => {
      fail = (error) => {
        for (const { child } of children) child.kill("SIGKILL");
        reject(error);
      };
      hang = setTimeout(() => fail(new Error(`the contenders did not finish within ${HANG_MS} ms`)), HANG_MS);
      let seen = -1;
      let since = Date.now();
      watch = setInterval(() => {
        let size = 0;
        try {
          size = statSync(log).size;
        } catch {}
        if (ready < CONTENDERS || size !== seen) [seen, since] = [size, Date.now()];
        else if (Date.now() - since > STALL_MS) fail(new Error(`no progress for ${STALL_MS} ms: a lock nobody takes over (${seen} bytes logged)`));
      }, 1_000);
    });
    for (let id = 0; id < CONTENDERS; id++) {
      const victimAt = VICTIMS.get(id) ?? 0;
      const child = fork(contender, [lockModule, file, log, String(id), String(victimAt || ACQUISITIONS), String(victimAt), String(TTL_MS)], {
        execArgv: [],
        env: uninstrumentedEnv(),
        stdio: ["ignore", "ignore", "pipe", "ipc"],
      });
      const entry = { id, child, victimAt, stderr: "" };
      child.stderr.on("data", (chunk) => (entry.stderr += chunk));
      entry.exit = new Promise((resolve) =>
        child.on("exit", (code) => {
          if (ready < CONTENDERS) fail(new Error(`contender ${id} exited before the start: ${entry.stderr}`));
          resolve(code);
        }),
      );
      child.on("message", (message) => {
        if (message === "ready" && ++ready === CONTENDERS) for (const other of children) if (other.id !== TAIL) other.child.send("go");
        if (message === "holding") {
          // Logged before the kill is sent: only after this line may another holder take this one's lock over.
          appendFileSync(log, `${JSON.stringify({ t: "kill", id, n: victimAt, at: Date.now() })}\n`);
          child.kill("SIGKILL");
          // The last victim's kill lets the tail start: even if every other contender has finished, it takes this lock over.
          if (++killed === VICTIMS.size) children[TAIL].child.send("go");
        }
      });
      children.push(entry);
    }
    let codes;
    try {
      codes = await Promise.race([Promise.all(children.map(({ exit }) => exit)), failed]);
    } finally {
      clearTimeout(hang);
      clearInterval(watch);
    }
    const elapsed = Date.now() - started;
    for (const [i, { id, victimAt, stderr }] of children.entries()) if (!victimAt) assert.equal(codes[i], 0, `contender ${id}: ${stderr}`);
    const lines = readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const verdict = judge(lines);
    const beside = readdirSync(dir).filter((name) => name.startsWith("lock."));
    t.diagnostic(`${verdict.acquisitions} acquisitions, ${verdict.forced} forced take-overs, ${beside.length} files beside the lock, ${elapsed} ms`);
    assert.ok(verdict.acquisitions >= 1000, `${verdict.acquisitions} acquisitions`);
    assert.equal(lines.filter((line) => line.t === "kill").length, VICTIMS.size);
    assert.deepEqual(verdict.overlaps, [], "one holder at a time");
    assert.deepEqual(verdict.notIncreasing, [], "strictly increasing epochs");
    assert.deepEqual([verdict.first, verdict.gaps], [1, []], "the epoch grows by one for each new holder, or past an epoch whose claim was given up");
    assert.equal(verdict.forced, VICTIMS.size, "every killed holder was taken over");
    // Bounded: the claims and done marks of the last KEEP_EPOCHS epochs, nothing a take-over renamed.
    assert.ok(beside.length <= 2 * (lockExports.KEEP_EPOCHS ?? 0), `${beside.length} files beside the lock: ${beside.join(", ")}`);
    if (process.env.CI) assert.ok(elapsed <= BUDGET_MS, `${elapsed} ms, over CI's budget of ${BUDGET_MS} ms`);
  },
);
