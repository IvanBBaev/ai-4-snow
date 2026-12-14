import { test } from "node:test";
import assert from "node:assert/strict";
import * as nodeFs from "node:fs";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readHistory } from "../../build/history.js";
import { runCli, testEnv, writeInstance, dataDir } from "../support/cli.mjs";
import { fakeFetch, scriptError, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";

function setup() {
  const env = testEnv();
  writeInstance(env, "dev");
  const script = path.join(tempDir("ai4snow-post-"), "q.js");
  writeFileSync(script, "return 1;");
  return { env, script };
}

async function run(env, script, post, { now, extra = [] } = {}) {
  return runCli(["run", script, "-i", "dev", ...extra], { env, fetchImpl: fakeFetch(scriptsBackground(post)).fetchImpl, ...(now ? { now } : {}) });
}

test("a history path that is a file: exit 0, result kept, a warning", async () => {
  const { env, script } = setup();
  mkdirSync(dataDir(env), { recursive: true });
  writeFileSync(path.join(dataDir(env), "history"), "not a folder");
  const { exit, json, stderr } = await run(env, script, scriptResult({ n: 1 }));
  assert.equal(exit, 0);
  assert.deepEqual(json.result, { n: 1 });
  assert.match(json.warnings[0], /^history not written: /);
  assert.match(stderr, /warning: history not written/);
});

test(
  "a read-only AI4SNOW_HOME: the run is refused with io before anything is sent, since its in-flight lock cannot be taken (B-023)",
  { skip: process.platform === "win32" ? "POSIX permissions" : process.getuid?.() === 0 ? "root ignores permissions" : false },
  async () => {
    const { env, script } = setup();
    chmodSync(env.AI4SNOW_HOME, 0o500);
    try {
      const instance = fakeFetch(scriptsBackground(scriptResult(2)));
      const { exit, json } = await runCli(["run", script, "-i", "dev"], { env, fetchImpl: instance.fetchImpl });
      assert.equal(exit, 2);
      assert.deepEqual([json.failure, json.ran, json.io.code], ["io", "no", "EACCES"]);
      assert.match(json.io.path, /^state\/dev1\/inflight\/[0-9a-f]{64}\/lock$/);
      assert.deepEqual(instance.calls, [], "nothing sent");
      // B-024: the started line goes once the flight is held, so with the lock refused no history line was tried.
      assert.equal(json.warnings, undefined);
      assert.match(json.next, /set AI4SNOW_DATA to the absolute path of a writable folder outside the project/);
    } finally {
      chmodSync(env.AI4SNOW_HOME, 0o700);
    }
  },
);

test("--no-history creates no history folder", async () => {
  const { env, script } = setup();
  assert.equal((await run(env, script, scriptResult(1), { extra: ["--no-history"] })).exit, 0);
  assert.equal(existsSync(path.join(dataDir(env), "history")), false);
});

test("every injected post-run failure keeps the exit code and the result of the clean run", async () => {
  const breakers = {
    "history is a file": (env) => (mkdirSync(dataDir(env), { recursive: true }), writeFileSync(path.join(dataDir(env), "history"), "x")),
    "history file is a folder": (env) => mkdirSync(path.join(dataDir(env), "history", "dev.jsonl"), { recursive: true }),
    "clock throws": () => () => {
      throw new Error("clock exploded");
    },
  };
  for (const post of [scriptResult({ ok: 1 }), scriptError({ message: "bad", line: 1 })]) {
    const clean = setup();
    const reference = await run(clean.env, clean.script, post);
    for (const [name, breakIt] of Object.entries(breakers)) {
      const { env, script } = setup();
      const now = breakIt(env);
      const broken = await run(env, script, post, { now: typeof now === "function" ? now : undefined });
      assert.equal(broken.exit, reference.exit, name);
      assert.deepEqual(broken.json.result, reference.json.result, name);
      assert.deepEqual(broken.json.error, reference.json.error, name);
      // B-025: a run that reached the instance also binds its instance key (that warning can come last).
      assert.ok(
        broken.json.warnings.some((warning) => /^history not written: /.test(warning)),
        name,
      );
    }
  }
});

/** CliDeps.fs whose writes to the journal fail with ENOSPC once `full()` says so. */
function fillingDisk(full) {
  const journal = new Set();
  return {
    ...nodeFs,
    openSync: (file, flags, mode) => {
      const fd = nodeFs.openSync(file, flags, mode);
      if (String(file).endsWith(".jsonl")) journal.add(fd);
      return fd;
    },
    closeSync: (fd) => {
      journal.delete(fd);
      nodeFs.closeSync(fd);
    },
    writeSync: (fd, ...rest) => {
      if (full() && journal.has(fd)) throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
      return nodeFs.writeSync(fd, ...rest);
    },
  };
}

// B-024: these cases break the journal before the run, so they stay read runs; a --write run is refused there instead
// (test/cli/write-ahead.test.js). After its POST a write-mode run keeps the rule above.
test("B-024: in write mode a journal that fails only after the POST is a warning: the run's exit, result and error stand", async () => {
  for (const [post, code] of [
    [scriptResult({ n: 1 }), 0],
    [scriptError({ message: "bad", line: 1 }), 1],
  ]) {
    const { env, script } = setup();
    let sent = false;
    const fetchImpl = fakeFetch(
      scriptsBackground((call) => {
        sent = true;
        return post(call);
      }),
    ).fetchImpl;
    const { exit, json } = await runCli(["run", script, "-i", "dev", "--write", "--reason", "the user asked"], {
      env,
      fetchImpl,
      seams: { fs: fillingDisk(() => sent) },
      approve: true,
    });
    assert.equal(exit, code, JSON.stringify(json));
    assert.deepEqual(
      [json.result, json.error, json.writesMayHaveCommitted],
      code ? [undefined, { message: "bad", line: 1 }, true] : [{ n: 1 }, undefined, undefined],
    );
    assert.equal(json.warnings?.at(-1), "history not written: ENOSPC");
    // The started line went first; the finished line did not make it, so the run reads back as ran unknown.
    assert.deepEqual(
      readHistory("dev", dataDir(env)).map((record) => [record.status, record.ran]),
      [["incomplete", "unknown"]],
    );
  }
});
