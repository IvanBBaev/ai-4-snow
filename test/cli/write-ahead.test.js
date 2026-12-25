// B-024 (WRITE-AHEAD-STRICT; OD-55 I4-U6, I4-U7; OD-32 C12): a write-mode run never posts
// without a durable `started` line, on any profile: an I/O error or a held journal lock before
// the POST is exit 2 `io` with zero requests. `--no-history`, `--no-rollback` and `--raw` with
// `--write` exit 64 on every profile before the script is read. Mutant M3 (the started line moved
// after the POST) dies here: the fake instance reads the journal when the POST arrives. On B-023's
// single flight the started line goes once the flight is held (the lock, the markers read, a write's
// marker on disk) and before the sign-in: B-023's refusals write none, and a line that cannot be
// written lands the flight as not sent, its marker removed.
// FIX-170: a write's started line keeps `posted.sha256`, the SHA-256 of the very text its POST carries.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { sendRun } from "../../build/flags/timeout.js";
import { POSTED_NONCE } from "../../build/input-hash.js";
import { runScript } from "../../build/runner.js";
import { isRetryableCode } from "../../build/fs/errors.js";
import { historyFile, JOURNAL_FIELDS, readHistory } from "../../build/history.js";
import { approvedArgv, dataDir, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";

const WRITE =
  "var gr = new GlideRecord('incident');\nif (gr.get('number', 'INC0000001')) {\n  gr.setValue('short_description', 'x');\n  gr.update();\n}\nreturn 1;";
const READ = "var ga = new GlideAggregate('incident');\nga.addAggregate('COUNT');\nga.query();\nreturn ga.next() ? Number(ga.getAggregate('COUNT')) : 0;";
/** A tier-X write: write mode without --write, once --allow unlocks it; as --raw posts it, without the top-level return. */
const PROPERTY = "gs.setProperty('x_acme.flag', 'on');\nreturn 1;";
const PROPERTY_RAW = "gs.setProperty('x_acme.flag', 'on');";
const WRITE_FLAGS = ["--write", "--reason", "the user asked to fix INC0000001"];
const ALLOWED = ["--allow", "WRITE-PROPERTY", "--reason", "the user asked to turn the flag on"];
const CONFIRM = ["--allow-protected", "--reason", "the user confirmed in chat", "--ticket", "CHG0000001"];

/** dev (unprotected), prod (protected) and the three scripts as files. */
function setup() {
  const env = testEnv();
  writeInstance(env, "dev");
  writeInstance(env, "prod", { protected: true });
  const dir = tempDir("ai4snow-wahead-");
  const put = (name, text) => (writeFileSync(path.join(dir, name), text), path.join(dir, name));
  return {
    env,
    files: { write: put("w.js", WRITE), read: put("r.js", READ), property: put("p.js", PROPERTY), propertyRaw: put("p-raw.js", PROPERTY_RAW) },
  };
}

/** The runs that must have their started line first, by profile: [label, profile, argv, write mode]. */
const RUNS = [
  ["--write on an unprotected profile", "dev", (files) => ["run", files.write, "-i", "dev", ...WRITE_FLAGS], true],
  ["a write the analyzer found, without --write", "dev", (files) => ["run", files.property, "-i", "dev", ...ALLOWED], true],
  ["a confirmed read on a protected profile", "prod", (files) => ["run", files.read, "-i", "prod", ...CONFIRM], false],
];

/**
 * CliDeps.fs: node:fs's calls, each first asking `fault(call, file)` for an errno code to throw.
 * `log` gets the calls that went through, in order, with each write's text.
 */
function seam(fault = () => undefined, log = []) {
  const files = new Map();
  const through = (call, file, run) => {
    const code = file === undefined ? undefined : fault(call, file);
    if (code) throw Object.assign(new Error(`${code}: injected`), { code });
    return run();
  };
  return {
    openSync: (file, flags, mode) =>
      through("open", String(file), () => {
        const fd = nodeFs.openSync(file, flags, mode);
        files.set(fd, String(file));
        log.push({ call: "open", file: String(file) });
        return fd;
      }),
    readSync: (fd, ...rest) => through("read", files.get(fd), () => nodeFs.readSync(fd, ...rest)),
    writeSync: (fd, buffer, offset, length) =>
      through("write", files.get(fd), () => {
        const written = nodeFs.writeSync(fd, buffer, offset, length);
        log.push({ call: "write", file: files.get(fd), text: Buffer.from(buffer.subarray(offset, offset + written)).toString("utf8") });
        return written;
      }),
    fsyncSync: (fd) =>
      through("fsync", files.get(fd), () => {
        nodeFs.fsyncSync(fd);
        log.push({ call: "fsync", file: files.get(fd) });
      }),
    closeSync: (fd) => {
      nodeFs.closeSync(fd);
      files.delete(fd);
    },
    fstatSync: (fd) => nodeFs.fstatSync(fd),
    lstatSync: (file) => nodeFs.lstatSync(file),
    renameSync: (from, to) => nodeFs.renameSync(from, to),
    unlinkSync: (file) => nodeFs.unlinkSync(file),
    mkdirSync: (file, options) => through("mkdir", String(file), () => nodeFs.mkdirSync(file, options)),
  };
}

const journal = (file) => file.endsWith(".jsonl");
/** The faults of AC 1, injected only into the journal's own file calls: [what, fault, the errno the run reports]. */
const FAULTS = [
  ["EACCES opening the journal", (call, file) => (call === "open" && journal(file) ? "EACCES" : undefined), "EACCES"],
  ["ENOSPC writing the started line", (call, file) => (call === "write" && journal(file) ? "ENOSPC" : undefined), "ENOSPC"],
  ["EIO flushing it to disk", (call, file) => (call === "fsync" && journal(file) ? "EIO" : undefined), "EIO"],
  ["EACCES creating the history folder", (call) => (call === "mkdir" ? "EACCES" : undefined), "EACCES"],
];

test("B-024 (AC 1): EACCES, ENOSPC or EIO on the journal before the POST: exit 2 io with zero requests, unprotected and protected; an unprotected read warns and runs", async () => {
  for (const [what, fault, code] of FAULTS) {
    for (const [label, name, argv, writeMode] of RUNS) {
      const { env, files } = setup();
      const instance = fakeFetch(scriptsBackground(scriptResult(1)));
      const { exit, json, stderr } = await runCli(argv(files), { env, fetchImpl: instance.fetchImpl, seams: { fs: seam(fault) }, approve: true });
      const at = `${label} × ${what}`;
      assert.equal(exit, 2, `${at}: ${JSON.stringify(json)}`);
      assert.deepEqual([json.ok, json.failure, json.ran, json.returned, json.instance], [false, "io", "no", false, name], at);
      // The errno and the history file below the data folder; in write mode also whether a later try may succeed.
      assert.deepEqual(json.io, { code, path: path.join("history", `${name}.jsonl`), ...(writeMode ? { retryable: isRetryableCode(code) } : {}) }, at);
      assert.match(
        json.message,
        writeMode
          ? new RegExp(`^Not sent: the run's started line could not be written to the journal and flushed to disk before the write \\(${code}: `)
          : new RegExp(`^Not sent: the history line could not be written before the run \\(${code}: `),
        at,
      );
      assert.deepEqual(instance.calls, [], `${at}: zero requests`);
      // Nothing was sent, so no execution-history row exists (B-028) and no journal line names the run.
      assert.deepEqual([json.historyId, json.reversible, json.historyFile], [undefined, undefined, undefined], at);
      assert.match(stderr, /^ai-4-snow: io: Not sent: /m, at);
    }
    // A read on an unprotected profile keeps today's rule: a warning, and the run is sent.
    const { env, files } = setup();
    const instance = fakeFetch(scriptsBackground(scriptResult(1)));
    const read = await runCli(["run", files.read, "-i", "dev"], { env, fetchImpl: instance.fetchImpl, seams: { fs: seam(fault) } });
    assert.deepEqual([read.exit, read.json.result], [0, 1], `a read × ${what}`);
    assert.ok(read.json.warnings.includes(`history not written: ${code}`), `a read × ${what}: ${JSON.stringify(read.json.warnings)}`);
    assert.ok(instance.log().includes("POST sys.scripts.do"), `a read × ${what} is sent`);
  }
  // --write on a protected profile never reaches the journal: B-227 refuses it as read-only first.
  const { env, files } = setup();
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const refused = await runCli(["run", files.read, "-i", "prod", ...CONFIRM, "--write"], {
    env,
    fetchImpl: instance.fetchImpl,
    seams: { fs: seam(FAULTS[0][1]) },
  });
  assert.deepEqual([refused.exit, refused.json.failure, refused.json.needsUserConfirmation, instance.calls], [3, "protected", false, []]);
});

test("B-024 (AC 1): a journal lock still held after its wait refuses the run before the POST: EBUSY, zero requests, on an unprotected and a protected profile", async () => {
  for (const [label, name, argv, writeMode] of RUNS.filter(([, , , writeMode], i) => !writeMode || i === 0)) {
    const { env, files } = setup();
    const file = historyFile(name, dataDir(env));
    mkdirSync(path.dirname(file), { recursive: true });
    // Another ai-4-snow process holds the journal's lock (a purge, say) and is alive (CliDeps.processAlive).
    writeFileSync(`${file}.lock`, JSON.stringify({ pid: 999_999, host: hostname(), startedAt: new Date().toISOString() }));
    const instance = fakeFetch(scriptsBackground(scriptResult(1)));
    const { exit, json } = await runCli(argv(files), { env, fetchImpl: instance.fetchImpl, seams: { processAlive: () => true }, approve: true });
    assert.equal(exit, 2, `${label}: ${JSON.stringify(json)}`);
    assert.deepEqual([json.failure, json.ran], ["io", "no"], label);
    assert.deepEqual(json.io, { code: "EBUSY", path: path.join("history", `${name}.jsonl`), ...(writeMode ? { retryable: true } : {}) }, label);
    assert.match(json.message, /\(EBUSY, the history file is locked by another ai-4-snow process \(pid 999999\) since /, label);
    assert.deepEqual(instance.calls, [], `${label}: zero requests`);
    assert.equal(nodeFs.existsSync(file), false, `${label}: no line was written past the lock`);
  }
});

test("B-024: a started line that cannot even be built refuses a write the same way: exit 2 io without a code, zero requests", async () => {
  const { env, files } = setup();
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const clock = () => {
    throw new Error("clock exploded");
  };
  // B-931: approved as its dry run printed it, with a clock that works; the hash binds no time.
  const approved = await approvedArgv(["run", files.write, "-i", "dev", ...WRITE_FLAGS], { env });
  const { exit, json } = await runCli(approved, { env, fetchImpl: instance.fetchImpl, now: clock });
  assert.deepEqual([exit, json.failure, json.ran], [2, "io", "no"], JSON.stringify(json));
  assert.deepEqual(json.io, { path: path.join("history", "dev.jsonl"), retryable: false });
  assert.match(json.message, /flushed to disk before the write \(clock exploded: /);
  assert.deepEqual(instance.calls, []);
});

/** Every entry below `dir` with its bytes (a folder as "<dir>"): what a refused command must leave as it was. */
function snapshot(dir) {
  const entries = {};
  for (const name of readdirSync(dir, { recursive: true }).map(String).sort()) {
    const file = path.join(dir, name);
    entries[name] = lstatSync(file).isDirectory() ? "<dir>" : readFileSync(file, "utf8");
  }
  return entries;
}

/** A stdin that records whether the CLI read it. */
function watchedStdin(text) {
  const stdin = {
    read: false,
    async *[Symbol.asyncIterator]() {
      stdin.read = true;
      yield text;
    },
  };
  return stdin;
}

/** A refusal's message, named flags first: B-227's on a protected instance, B-024's with --write. */
const refusedOnProtected = (given) =>
  `${given.join(" and ")} ${given.length > 1 ? "are" : "is"} refused on a protected instance: every run there is journaled, wrapped and load-guarded. Drop ${given.length > 1 ? "them" : "it"}.`;
const refusedWithWrite = (given) =>
  `${given.join(" and ")} ${given.length > 1 ? "are" : "is"} refused with --write: a write is sent only once its journal line is on disk, ` +
  `through the wrapper, recording its rollback context. Drop ${given.length > 1 ? "them" : "it"}.`;

test("B-024 (AC 2): --write with --no-history, --no-rollback or --raw exits 64 on every profile, before the script is read, with zero requests", async () => {
  for (const flags of [["--no-history"], ["--no-rollback"], ["--raw"], ["--no-history", "--raw", "--no-rollback"]]) {
    for (const profile of ["unprotected", "protected", "missing"]) {
      for (const [command, mode] of [["run", []], ["run", ["--dry-run"]], ...(flags.length === 1 && flags[0] === "--raw" ? [["check", []]] : [])]) {
        const label = `${command} ${[...flags, ...mode].join(" ")} on a ${profile} profile`;
        const env = testEnv();
        if (profile !== "missing") writeInstance(env, "dev", { protected: profile === "protected" });
        const cwd = tempDir("ai4snow-wflags-");
        const before = { home: snapshot(env.AI4SNOW_HOME), cwd: snapshot(cwd) };
        const stdin = watchedStdin(WRITE);
        const instance = fakeFetch({});
        const { exit, json } = await runCli([command, "-", "-i", "dev", ...WRITE_FLAGS, ...flags, ...mode], {
          env,
          stdin,
          fetchImpl: instance.fetchImpl,
          rawProduction: null,
          cwd: () => cwd,
        });
        // The profile is resolved first: an unknown one is a config error. On a protected instance B-227's own refusal of
        // --no-history and --raw comes first; --no-rollback alone meets B-024's, as every flag does elsewhere.
        const ownOnProtected = flags.filter((flag) => flag === "--no-history" || flag === "--raw");
        if (profile === "missing") {
          assert.deepEqual([exit, json.failure], [64, "config"], `${label}: ${JSON.stringify(json)}`);
          assert.match(json.message, /^Unknown instance "dev"\./, label);
        } else if (profile === "protected" && ownOnProtected.length) {
          assert.deepEqual([exit, json.failure], [64, "usage"], `${label}: ${JSON.stringify(json)}`);
          assert.equal(json.message, refusedOnProtected(ownOnProtected), label);
        } else {
          assert.deepEqual([exit, json.failure], [64, "usage"], `${label}: ${JSON.stringify(json)}`);
          assert.equal(json.message, refusedWithWrite(flags), label);
          // The hint names what the journal and the rollback context give.
          assert.match(json.hint, /^The journal's started line is flushed to disk before the POST and keeps the script, its flags, reason and ticket/, label);
          assert.match(json.hint, /The rollback context, which --write records, lets the user roll back the run's record changes in the instance\.$/, label);
        }
        assert.deepEqual(instance.calls, [], `${label}: zero requests`);
        assert.equal(stdin.read, false, `${label}: the script was not read`);
        assert.deepEqual({ home: snapshot(env.AI4SNOW_HOME), cwd: snapshot(cwd) }, before, `${label}: nothing written`);
      }
    }
  }
  // A script file is not read either: a missing one would be an input error.
  const env = testEnv();
  writeInstance(env, "dev");
  for (const command of ["run", "check"]) {
    const missing = path.join(tempDir("ai4snow-wflags-"), "missing.js");
    const { exit, json } = await runCli([command, missing, "-i", "dev", ...WRITE_FLAGS, "--raw"], { env, rawProduction: null });
    assert.deepEqual([exit, json.failure, json.message], [64, "usage", refusedWithWrite(["--raw"])], command);
  }
});

test("B-024: a write the analyzer found refuses --no-history and --raw without --write too, before any request; a block, and a protected refusal, come first", async () => {
  const { env, files } = setup();
  const before = snapshot(env.AI4SNOW_HOME);
  for (const flags of [["--no-history"], ["--raw"]]) {
    for (const [command, mode] of [["run", []], ["run", ["--dry-run"]], ...(flags[0] === "--raw" ? [["check", []]] : [])]) {
      const label = `${command} ${[...flags, ...mode].join(" ")}`;
      const instance = fakeFetch(scriptsBackground(scriptResult(1)));
      const script = flags[0] === "--raw" ? files.propertyRaw : files.property;
      const { exit, json } = await runCli([command, script, "-i", "dev", ...ALLOWED, ...flags, ...mode], {
        env,
        fetchImpl: instance.fetchImpl,
        rawProduction: null,
      });
      assert.deepEqual([exit, json.failure], [64, "usage"], `${label}: ${JSON.stringify(json)}`);
      assert.match(json.message, new RegExp(`^${flags[0]} is refused in write mode \\(the analyzer found a write or a tier-X operation\\)`), label);
      assert.deepEqual(instance.calls, [], `${label}: zero requests`);
    }
  }
  assert.deepEqual(snapshot(env.AI4SNOW_HOME), before, "nothing written: no journal line, no state");
  // --no-rollback changes nothing without --write: that write is sent, with its started line first.
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const sent = await runCli(["run", files.property, "-i", "dev", ...ALLOWED, "--no-rollback"], { env, fetchImpl: instance.fetchImpl, approve: true });
  assert.deepEqual([sent.exit, readHistory("dev", dataDir(env)).map((r) => r.status)], [0, ["finished"]]);
  // A write the analyzer blocks is reported as blocked, not refused for the flag.
  const blocked = await runCli(["run", files.write, "-i", "dev", "--no-history"], { env, fetchImpl: fakeFetch({}).fetchImpl });
  assert.deepEqual([blocked.exit, blocked.json.failure], [3, "blocked"]);
  // On a protected profile the write is refused as read-only (B-227), --no-rollback or not.
  const guarded = await runCli(["run", files.property, "-i", "prod", ...CONFIRM, "--allow", "WRITE-PROPERTY", "--no-rollback"], {
    env,
    fetchImpl: fakeFetch({}).fetchImpl,
  });
  assert.deepEqual([guarded.exit, guarded.json.failure, guarded.json.needsUserConfirmation], [3, "protected", false]);
});

test("B-024 (AC 4, mutant M3): when the POST arrives, the run's started line is in the journal and was flushed to disk after it was written", async () => {
  const runs = [...RUNS, ["a read on an unprotected profile", "dev", (files) => ["run", files.read, "-i", "dev"], false]];
  for (const [label, name, argv] of runs) {
    const { env, files } = setup();
    const log = [];
    let seen;
    const instance = fakeFetch(
      scriptsBackground((call) => {
        const id = call.body.get("script").match(/\n\/\/ ai-4-snow \S+ run ([0-9a-f-]{36})/)?.[1];
        const record = readHistory(name, dataDir(env)).find((entry) => entry.id === id);
        const written = log.findLastIndex((entry) => entry.call === "write" && entry.text.includes(`"kind":"started","id":"${id}"`));
        seen = {
          id,
          status: record?.status,
          flushed: written >= 0 && log.slice(written + 1).some((entry) => entry.call === "fsync" && entry.file === log[written].file),
        };
        // M3: a run that posts before its started line exists gets no answer.
        if (!record) throw new Error("the run's started line is not in the journal when its POST arrives");
        return scriptResult(1)(call);
      }),
    );
    const { exit, json } = await runCli(argv(files), { env, fetchImpl: instance.fetchImpl, seams: { fs: seam(undefined, log) }, approve: true });
    assert.equal(exit, 0, `${label}: ${JSON.stringify(json)}`);
    assert.match(seen.id, /^[0-9a-f-]{36}$/, label);
    assert.deepEqual([seen.status, seen.flushed], ["incomplete", true], label);
  }
});

const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PLANTED_RUN = "00000000-0000-4000-8000-000000000001";
/** B-023's folder of an instance key (a profile's first host label: dev1, prod1). */
const flightOf = (env, key = "dev1") => path.join(dataDir(env), "state", key);
/** What B-023 holds in such a folder: the in-flight locks and the unresolved markers. */
const heldIn = (folder) => {
  const locks = path.join(folder, "inflight");
  const markers = path.join(folder, "unresolved");
  return {
    locks: nodeFs.existsSync(locks) ? readdirSync(locks).filter((hash) => nodeFs.existsSync(path.join(locks, hash, "lock"))).length : 0,
    markers: nodeFs.existsSync(markers) ? readdirSync(markers).filter((name) => RUN_ID.test(name)).length : 0,
  };
};
/** What a flight left in its instance key's folder: everything but B-025's salt and identity binding, which a run that ran keeps. */
const flightLeft = (env, key = "dev1") =>
  nodeFs.existsSync(flightOf(env, key)) ? readdirSync(flightOf(env, key)).filter((name) => name !== "keys.salt" && name !== "identity.json") : [];
const posts = (instance) => instance.calls.filter((call) => call.key === "POST sys.scripts.do").length;
/** B-023's state planted for a script on dev: another run's live lock (busy), a write's marker (unresolved), a lock folder that cannot be made (io). */
const PLANT = {
  busy: (env, script) => {
    const dir = path.join(flightOf(env), "inflight", sha256(script));
    mkdirSync(dir, { recursive: true });
    const holder = { pid: 1, host: "elsewhere", startedAt: "2026-01-02T03:04:05.000Z", expiresAt: "2099-01-01T00:00:00.000Z", epoch: 1 };
    writeFileSync(path.join(dir, "lock"), `${JSON.stringify({ ...holder, token: "t" })}\n`);
    writeFileSync(path.join(dir, "run.json"), `${JSON.stringify({ v: 1, runId: PLANTED_RUN, instance: "dev", epoch: 1, startedAt: holder.startedAt })}\n`);
  },
  unresolved: (env, script) => {
    const dir = path.join(flightOf(env), "unresolved");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, PLANTED_RUN),
      `${JSON.stringify({ v: 1, runId: PLANTED_RUN, scriptHash: sha256(script), instance: "dev", at: "2026-01-02T03:04:05.000Z" })}\n`,
    );
  },
  io: (env) => {
    mkdirSync(flightOf(env), { recursive: true });
    writeFileSync(path.join(flightOf(env), "inflight"), "not a folder");
  },
};

test("FIX-170: a write's started line holds posted.sha256, the SHA-256 of the text its POST carries, on disk before the POST; a read's and a probe's hold none", async () => {
  const writes = [
    ...RUNS,
    ["a write with a file", "dev", (files) => ["run", files.write, "-i", "dev", ...WRITE_FLAGS, "--file", `input=${files.write}`], true],
    ["a probe", "dev", () => ["probe", "--capabilities", "-i", "dev"], false],
  ];
  const hashes = new Set();
  for (const [label, name, argv, writeMode] of writes) {
    const { env, files } = setup();
    let text;
    let atPost;
    const instance = fakeFetch(
      scriptsBackground((call) => {
        text = call.body.get("script");
        atPost = readHistory(name, dataDir(env)).at(-1)?.started;
        return scriptResult(1)(call);
      }),
    );
    const { json } = await runCli(argv(files), { env, fetchImpl: instance.fetchImpl, approve: true });
    assert.ok(text && atPost, `${label}: ${JSON.stringify(json)}`);
    assert.deepEqual(atPost.posted, writeMode ? { sha256: sha256(text) } : undefined, label);
    if (!writeMode) continue;
    hashes.add(atPost.posted.sha256);
    // history show prints it whole (its schema is checked by runCli).
    const shown = await runCli(["history", "show", atPost.id, "-i", name], { env });
    assert.deepEqual(shown.json.entry.started.posted, atPost.posted, label);
  }
  assert.equal(hashes.size, 3);
  assert.deepEqual(JOURNAL_FIELDS["posted.sha256"], ["B-918", "B-921"], "the field names its readers");
});

test("B-024 on B-023: before any request the run's flight is held and then its started line is on disk, flushed: nothing is sent unless both are", async () => {
  for (const [label, name, argv, writeMode] of RUNS) {
    const { env, files } = setup();
    const log = [];
    let atJournal;
    // The first call of the journal's own: B-023's lock, and a write's marker, are on disk by then.
    const watch = (call, file) => {
      if (call === "mkdir" || journal(file)) atJournal ??= heldIn(flightOf(env, `${name}1`));
    };
    const instance = fakeFetch(scriptsBackground(scriptResult(1)));
    let atFirst;
    const fetchImpl = (url, init) => {
      const written = log.findLastIndex((entry) => entry.call === "write" && entry.text.includes('"kind":"started"'));
      atFirst ??= {
        ...heldIn(flightOf(env, `${name}1`)),
        journal: readHistory(name, dataDir(env)).map((record) => record.status),
        flushed: written >= 0 && log.slice(written + 1).some((entry) => entry.call === "fsync" && entry.file === log[written].file),
      };
      return instance.fetchImpl(url, init);
    };
    const { exit, json } = await runCli(argv(files), { env, fetchImpl, seams: { fs: seam(watch, log) }, approve: true });
    assert.equal(exit, 0, `${label}: ${JSON.stringify(json)}`);
    assert.deepEqual(atJournal, { locks: 1, markers: writeMode ? 1 : 0 }, `${label}: the flight was held before the journal was touched`);
    assert.deepEqual(atFirst, { locks: 1, markers: writeMode ? 1 : 0, journal: ["incomplete"], flushed: true }, `${label}: at the sign-in`);
    assert.deepEqual(flightLeft(env, `${name}1`), [], `${label}: a final outcome leaves no lock and no marker`);
  }
});

test("B-024 on B-023: a started line that cannot be written lands the flight as not sent: the lock and a write's marker go, and the same script runs next", async () => {
  for (const [what, fault, code] of FAULTS) {
    for (const [label, name, argv, writeMode] of RUNS) {
      const { env, files } = setup();
      const key = `${name}1`;
      let atJournal;
      const watch = (call, file) => {
        if (call === "mkdir" || journal(file)) atJournal ??= heldIn(flightOf(env, key));
        return fault(call, file);
      };
      const instance = fakeFetch(scriptsBackground(scriptResult(1)));
      const { exit, json } = await runCli(argv(files), { env, fetchImpl: instance.fetchImpl, seams: { fs: seam(watch) }, approve: true });
      const at = `${label} × ${what}`;
      assert.deepEqual([exit, json.failure, json.ran, json.io?.code, instance.calls], [2, "io", "no", code, []], `${at}: ${JSON.stringify(json)}`);
      assert.deepEqual(atJournal, { locks: 1, markers: writeMode ? 1 : 0 }, `${at}: the flight was held first`);
      // B-239: the started line bound the key and made its salt first; those stay, as after a run.
      assert.deepEqual(flightLeft(env, key), [], `${at}: the marker and the lock went with the refusal`);
      assert.equal(json.warnings, undefined, `${at}: landing the flight reported nothing`);
      // Nothing was sent, so no marker refuses the script as unresolved: it runs next.
      const next = fakeFetch(scriptsBackground(scriptResult(1)));
      const again = await runCli(argv(files), { env, fetchImpl: next.fetchImpl, approve: true });
      assert.deepEqual([again.exit, posts(next)], [0, 1], `${at}, then again: ${JSON.stringify(again.json)}`);
      assert.deepEqual(flightLeft(env, key), [], `${at}, then again: nothing left`);
    }
  }
});

test("B-024 on B-023: a write-ahead that throws lands the flight as not sent too, and sendRun sends nothing", async () => {
  const home = tempDir("ai4snow-wahead-home-");
  const profile = { name: "dev", baseUrl: "https://dev1.service-now.com", user: "admin", password: "pw", protected: false };
  const instance = fakeFetch({});
  let held;
  const post = {
    command: "run",
    id: PLANTED_RUN,
    writeMode: true,
    stderr: { write: () => true },
    ahead: () => {
      held = heldIn(path.join(home, "state", "dev1"));
      throw new Error("the started line threw");
    },
  };
  await assert.rejects(sendRun(profile, WRITE, { home, fetchImpl: instance.fetchImpl }, post), /^Error: the started line threw$/);
  assert.deepEqual(held, { locks: 1, markers: 1 }, "it ran once the flight was held");
  assert.equal(nodeFs.existsSync(path.join(home, "state", "dev1")), false, "the marker and the lock went");
  assert.deepEqual(instance.calls, []);
});

/** A profile, a data folder and a fake instance for sendRun itself; `held()` says what B-023 holds in that folder. */
function sendRunSetup() {
  const home = tempDir("ai4snow-wahead-home-");
  const profile = { name: "dev", baseUrl: "https://dev1.service-now.com", user: "admin", password: "pw", protected: false };
  return { home, profile, instance: fakeFetch({}), held: () => nodeFs.existsSync(path.join(home, "state")) };
}

test("B-024: sendRun refuses a run without its write-ahead before the flight, a write's and a read's: it throws, nothing is held or sent", async () => {
  for (const writeMode of [true, false]) {
    const { home, profile, instance, held } = sendRunSetup();
    // The type requires ahead; a caller it does not reach (this one, say) gets no run without it.
    const post = { command: "run", id: PLANTED_RUN, writeMode, stderr: { write: () => true } };
    await assert.rejects(sendRun(profile, WRITE, { home, fetchImpl: instance.fetchImpl }, post), /^Error: sendRun needs the run's write-ahead \(B-024\)/);
    assert.equal(held(), false, `writeMode ${writeMode}: no lock and no marker`);
    assert.deepEqual(instance.calls, [], `writeMode ${writeMode}: zero requests`);
  }
});

test("B-024 with B-020: a nonce runScript would refuse is refused by sendRun before the flight, as runScript refuses it: no lock, marker or started line", async () => {
  for (const nonce of [POSTED_NONCE, "x", ""]) {
    const { home, profile, instance, held } = sendRunSetup();
    let asked = 0;
    const post = { command: "run", id: PLANTED_RUN, writeMode: true, stderr: { write: () => true }, ahead: () => void asked++ };
    const refused = await sendRun(profile, WRITE, { home, nonce, fetchImpl: instance.fetchImpl }, post);
    const { durationMs: _sent, ...got } = refused;
    const { durationMs: _direct, ...direct } = await runScript(profile, WRITE, { nonce, fetchImpl: instance.fetchImpl });
    assert.deepEqual(got, direct, `nonce "${nonce}": runScript's own refusal`);
    assert.deepEqual([refused.failure, refused.ran], ["transport", "no"], `nonce "${nonce}"`);
    assert.equal(asked, 0, `nonce "${nonce}": no started line was asked for`);
    assert.equal(held(), false, `nonce "${nonce}": no lock and no marker`);
    assert.deepEqual(instance.calls, [], `nonce "${nonce}": zero requests`);
  }
});

test("B-024 with B-931: a write B-931's gate refuses writes no started line and takes no lock or marker; a never block writes its blocked line only", async () => {
  for (const [label, argv, failure, statuses] of [
    ["no --approve", (files) => ["run", files.write, "-i", "dev", ...WRITE_FLAGS], "precondition", []],
    ["another hash", (files) => ["run", files.write, "-i", "dev", ...WRITE_FLAGS, "--approve", "0".repeat(64)], "precondition", []],
    ["a never block", (files) => ["run", files.control, "-i", "dev", "--allow", "WRITE-PROPERTY", "--reason", "fix"], "blocked", ["blocked"]],
  ]) {
    const { env, files } = setup();
    files.control = path.join(path.dirname(files.write), "control.js");
    writeFileSync(files.control, "gs.setProperty('glide.rollback.x_acme', 'x');\nreturn 1;\n");
    const instance = fakeFetch({});
    const out = await runCli(argv(files), { env, fetchImpl: instance.fetchImpl });
    assert.deepEqual([out.exit, out.json.failure, out.json.ran, instance.calls], [3, failure, "no", []], `${label}: ${out.stdout}`);
    assert.deepEqual(
      readHistory("dev", dataDir(env)).map((record) => record.status),
      statuses,
      `${label}: no started line`,
    );
    // B-239: a never block's blocked line bound the key and made its salt first; those stay.
    assert.deepEqual(flightLeft(env), [], `${label}: no lock and no marker`);
  }
});

test("B-024 on B-023: busy, unresolved and B-023's io come before the started line and write none, also when the journal cannot be written", async () => {
  for (const [failure, exit] of [
    ["busy", 2],
    ["unresolved", 3],
    ["io", 2],
  ]) {
    for (const broken of [false, true]) {
      const { env, files } = setup();
      PLANT[failure](env, WRITE);
      const instance = fakeFetch({});
      const out = await runCli(["run", files.write, "-i", "dev", ...WRITE_FLAGS], {
        env,
        fetchImpl: instance.fetchImpl,
        ...(broken ? { seams: { fs: seam(FAULTS[0][1]) } } : {}),
        approve: true,
      });
      const label = `${failure}${broken ? " with a journal that cannot be opened" : ""}`;
      assert.deepEqual([out.exit, out.json.failure, out.json.ran, instance.calls], [exit, failure, "no", []], `${label}: ${JSON.stringify(out.json)}`);
      if (failure === "io") assert.match(out.json.io.path, /^state\/dev1\/inflight(\/|$)/, label);
      assert.equal(nodeFs.existsSync(historyFile("dev", dataDir(env))), false, `${label}: no started line`);
      assert.equal(out.json.historyFile, undefined, label);
    }
  }
});

test("B-024 on B-023: --write with --no-history, --no-rollback or --raw is refused before B-023's lock and markers: exit 64 over a live lock and a marker", async () => {
  for (const failure of ["busy", "unresolved"]) {
    for (const flag of ["--no-history", "--no-rollback", "--raw"]) {
      const { env, files } = setup();
      PLANT[failure](env, WRITE);
      const before = snapshot(dataDir(env));
      const instance = fakeFetch({});
      const { exit, json } = await runCli(["run", files.write, "-i", "dev", ...WRITE_FLAGS, flag], { env, fetchImpl: instance.fetchImpl, rawProduction: null });
      const label = `${flag} over ${failure}`;
      assert.deepEqual([exit, json.failure, json.message, instance.calls], [64, "usage", refusedWithWrite([flag]), []], `${label}: ${JSON.stringify(json)}`);
      assert.deepEqual(snapshot(dataDir(env)), before, `${label}: the lock and the marker as they were, nothing written`);
    }
  }
  // A write the analyzer found: its refusal after the analysis also comes before the flight.
  const { env, files } = setup();
  PLANT.unresolved(env, PROPERTY);
  const before = snapshot(dataDir(env));
  const instance = fakeFetch({});
  const { exit, json } = await runCli(["run", files.property, "-i", "dev", ...ALLOWED, "--no-history"], { env, fetchImpl: instance.fetchImpl });
  assert.deepEqual([exit, json.failure, instance.calls], [64, "usage", []], JSON.stringify(json));
  assert.match(json.message, /^--no-history is refused in write mode \(the analyzer found a write or a tier-X operation\)/);
  assert.deepEqual(snapshot(dataDir(env)), before);
});

test("B-024: --help names write mode on run's --no-history and --raw lines only; probe, never in write mode, has a --no-history line of its own", async () => {
  const run = await runCli(["run", "--help"]);
  for (const flag of ["--no-history", "--raw"]) {
    assert.match(run.stdout, new RegExp(`^ {2}${flag} +.*; refused with --write, or when the analyzer finds a write or tier-X operation$`, "m"), flag);
  }
  const probe = await runCli(["probe", "--help"]);
  assert.equal(
    probe.stdout.split("\n").find((line) => line.trimStart().startsWith("--no-history")),
    `  ${"--no-history".padEnd(24)}Do not append the probe (its sign-in, or --capabilities) to the local history; refused on a protected instance`,
  );
  // The flag still works there: probe --capabilities on an unprotected profile writes no journal line with it, and one without it.
  for (const [extra, journaled] of [
    [["--no-history"], false],
    [[], true],
  ]) {
    const { env } = setup();
    const { exit, stdout } = await runCli(["probe", "-i", "dev", "--capabilities", ...extra], {
      env,
      fetchImpl: fakeFetch(scriptsBackground(scriptResult(1))).fetchImpl,
    });
    assert.equal(exit, 0, stdout);
    assert.equal(nodeFs.existsSync(historyFile("dev", dataDir(env))), journaled, extra.join(" ") || "without --no-history");
  }
});
