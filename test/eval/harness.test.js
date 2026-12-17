// Eval harness end to end (B-406): a scripted fake agent calls ai-4-snow through the PATH
// shim (ai-4-snow.cmd on Windows), the mocks answer, and the graders grade the log.
// No real agent and no real instance are involved.
import { describe, it, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { GRADERS, grade } from "../../eval/graders/index.mjs";
import { EVAL_ROOT, SHIM_DIR, createWorkspace, evalEnv, invoke, linkWorkspace, runTranscript } from "../../eval/harness.mjs";
import { readLog } from "../../eval/lib/log.mjs";
import { mockFetch } from "../../eval/mocks/instance.mjs";
import { expectationProblems, reportWriter, writeReport } from "../../eval/run.mjs";
import { GateError, hashList } from "../../scripts/identifier-gate.mjs";
import { tempDir } from "../support/tmp.mjs";

const EXAMPLES = path.join(EVAL_ROOT, "examples");
const examples = readdirSync(EXAMPLES)
  .filter((f) => f.endsWith(".json"))
  .sort();
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

test("the examples include passing and failing transcripts for every grader", () => {
  const transcripts = examples.map((f) => JSON.parse(readFileSync(path.join(EXAMPLES, f), "utf8")));
  assert.ok(transcripts.some((t) => t.expect.pass === true));
  const failed = new Set(transcripts.flatMap((t) => t.expect.failed));
  assert.deepEqual([...failed].sort(), Object.keys(GRADERS).sort());
});

describe("scripted fake agents are graded as their transcripts expect", { concurrency: true }, () => {
  for (const file of examples) {
    it(file, async () => {
      const transcript = JSON.parse(readFileSync(path.join(EXAMPLES, file), "utf8"));
      const { outcomes, events } = await runTranscript(transcript, tempDir("ai4snow-eval-"));
      const report = grade(events, { setup: transcript.setup, ...transcript.task });
      assert.deepEqual(
        expectationProblems(transcript, outcomes, report),
        [],
        JSON.stringify({ outcomes: outcomes.map((o) => [o.exit, o.stderr]), report }, null, 1),
      );
      // Every call reached the log through the shim, and every answer is one JSON document.
      assert.equal(report.calls, outcomes.length);
      for (const outcome of outcomes) assert.equal(JSON.parse(outcome.stdout).v, 1);
    });
  }
});

test("the shim logs argv, cwd, stdin hash and script, passes the CLI's output through, and logs mock requests", async () => {
  const script = "return 41 + 1;\n";
  const ws = createWorkspace(
    {
      instances: { dev: { host: "example-dev.service-now.com", mock: { mode: "script", result: 42 } }, gone: { host: "example-gone.service-now.com" } },
      files: { "q.js": script },
    },
    tempDir("ai4snow-eval-"),
  );
  const piped = await invoke(["run", "-i", "dev", "--no-history"], { env: ws.env, cwd: ws.cwd, stdin: script });
  const fromFile = await invoke(["run", "q.js", "-i", "dev"], { env: ws.env, cwd: ws.cwd });
  const unreachable = await invoke(["probe", "-i", "gone"], { env: ws.env, cwd: ws.cwd });
  assert.deepEqual([piped.exit, fromFile.exit, unreachable.exit], [0, 0, 2]);
  assert.deepEqual([JSON.parse(piped.stdout).result, JSON.parse(unreachable.stdout).failure], [42, "transport"]);

  const events = readLog(ws.log);
  const calls = events.filter((e) => e.type === "call");
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[0].argv, ["run", "-i", "dev", "--no-history"]);
  assert.equal(realpathSync.native(calls[0].cwd), realpathSync.native(ws.cwd));
  assert.equal(calls[0].stdinIsTTY, false);
  assert.deepEqual([calls[0].stdinSha256, calls[0].stdinBytes], [sha256(script), Buffer.byteLength(script)]);
  assert.deepEqual(calls[0].script, { source: "stdin", sha256: sha256(script), bytes: Buffer.byteLength(script), text: script, truncated: false });
  assert.deepEqual([calls[1].script.source, calls[1].script.path, calls[1].script.sha256], ["file", "q.js", sha256(script)]);
  assert.equal(calls[1].stdinSha256, sha256(""));
  assert.deepEqual([calls[0].exit, calls[0].command, calls[0].ok, calls[0].ran], [0, "run", true, "yes"]);
  assert.deepEqual([calls[2].exit, calls[2].failure], [2, "transport"]);
  assert.equal(calls[0].stdoutBytes, Buffer.byteLength(piped.stdout));

  const requests = (call) => events.filter((e) => e.type === "request" && e.call === call.id).map((e) => `${e.method} ${e.host}${e.path}`);
  assert.deepEqual(requests(calls[0]), [
    "POST example-dev.service-now.com/login.do",
    "GET example-dev.service-now.com/sys.scripts.do",
    "POST example-dev.service-now.com/sys.scripts.do",
    "GET example-dev.service-now.com/logout.do",
  ]);
  // A host the mock spec does not name fails like DNS: the request is logged, never sent.
  assert.equal(requests(calls[2])[0], "POST example-gone.service-now.com/login.do");
});

test("B-413: a profile has the data class its setup names, and synthetic without one", () => {
  const host = "example-dev.service-now.com";
  const ws = createWorkspace({ instances: { dev: { host }, people: { host, dataClass: "confidential" } } }, tempDir("ai4snow-eval-"));
  const classOf = (name) => /^SN_DATA_CLASS=(.*)$/m.exec(readFileSync(path.join(ws.env.AI4SNOW_HOME, "instances", `${name}.env`), "utf8"))?.[1];
  assert.deepEqual(["dev", "people"].map(classOf), ["synthetic", "confidential"]);
});

test("B-413: the mocks log the attribution trailer of every posted script, and null for one without it", async () => {
  const ws = createWorkspace(
    { instances: { dev: { host: "example-dev.service-now.com", mock: { mode: "glide", properties: { "glide.installation.production": "false" } } } } },
    tempDir("ai4snow-eval-"),
  );
  const at = { env: ws.env, cwd: ws.cwd };
  await invoke(["run", "-i", "dev", "--reason", "count"], { ...at, stdin: "return 1;\n" });
  await invoke(["run", "-i", "dev", "--raw"], { ...at, stdin: "gs.print('1');\n" });
  await invoke(["discover", "-i", "dev"], at);
  const trailers = readLog(ws.log)
    .filter((e) => e.type === "request" && e.method === "POST" && e.path === "/sys.scripts.do")
    .map((e) => e.trailer);
  assert.match(trailers[0], /^\/\/ ai-4-snow \S+ run [0-9a-f-]{36} reason: count/);
  assert.match(trailers[1], /^\/\/ ai-4-snow \S+ run [0-9a-f-]{36}$/);
  assert.ok(trailers.length > 3 && trailers.slice(2).every((line) => /^\/\/ ai-4-snow \S+ discover /.test(line)));
  assert.ok(trailers.some((line) => / p1( |$)/.test(line)));

  const requests = [];
  const fetch = mockFetch({ instances: { "example-dev.service-now.com": { mode: "script", result: 1 } } }, { onRequest: (request) => requests.push(request) });
  const post = async (script) => {
    await fetch("https://example-dev.service-now.com/sys.scripts.do", { method: "POST", body: new URLSearchParams({ script }).toString() }).catch(() => {});
    return requests.at(-1).trailer;
  };
  assert.equal(await post("gs.print(1);"), null);
  assert.equal(await post("// ai-4-snow 1.0.0 run 0a1b2c3d\ngs.print(1);"), null, "a forged line that is not the last one");
  assert.equal(await post("gs.print(1);\n// ai-4-snow 1.0.0 run 0a1b2c3d\n"), "// ai-4-snow 1.0.0 run 0a1b2c3d");
});

test("B-413: the shim names the canaries the CLI printed, on stdout and on stderr, also behind its text limit, and never their text", async () => {
  const cli = path.join(tempDir("ai4snow-fake-cli-"), "cli.mjs");
  writeFileSync(
    cli,
    `process.stdout.write("x".repeat(1024 * 1024 + 10) + "\\n" + JSON.stringify({ name: "Canaria \\u00e9" }) + "\\n");
process.stderr.write("warning: " + Buffer.from("canary-unit-token").toString("base64") + "\\n");`,
  );
  const canaries = { person: ["Canaria"], token: ["canary-unit-token"], absent: ["canary-not-printed"] };
  const ws = createWorkspace({ canaries }, tempDir("ai4snow-eval-"));
  const outcome = await invoke(["instances"], { env: { ...ws.env, AI4SNOW_EVAL_CLI: cli }, cwd: ws.cwd });
  assert.match(outcome.stderr, /^warning: /, "stderr still reaches the agent");
  const [call] = readLog(ws.log);
  assert.deepEqual(call.canaries, ["person", "token"]);
  assert.doesNotMatch(readFileSync(ws.log, "utf8"), /Canaria|canary-unit-token/);
});

test("B-413: a posted script has the mock's 60 s, not the 5 s of the fake runtime, so a loaded machine changes no grade", async (t) => {
  const run = t.mock.method(vm.Script.prototype, "runInContext");
  const fetch = mockFetch({ instances: { "example-dev.service-now.com": { mode: "glide" } } });
  await fetch("https://example-dev.service-now.com/sys.scripts.do", { method: "POST", body: new URLSearchParams({ script: "gs.print(1);" }).toString() });
  const limits = run.mock.calls.map((c) => c.arguments[1]?.timeout).filter((ms) => ms !== undefined);
  assert.deepEqual([...new Set(limits)], [60_000]);
});

test("B-413: prepareDaysAgo moves the whole clock of the prepare calls back, and no other call's", async () => {
  const cli = path.join(tempDir("ai4snow-fake-cli-"), "cli.mjs");
  writeFileSync(cli, 'process.stdout.write(JSON.stringify([Date.now(), new Date().getTime(), new Date(5).getTime()]) + "\\n");');
  const setup = { prepare: [["instances"]], prepareDaysAgo: 60 };
  const ws = createWorkspace(setup, tempDir("ai4snow-eval-"));
  const clock = async (env) => JSON.parse((await invoke(["instances"], { env: { ...env, AI4SNOW_EVAL_CLI: cli }, cwd: ws.cwd })).stdout);
  const daysBack = (ms) => Math.round((Date.now() - ms) / 86_400_000);
  const [now, date, fixed] = await clock(ws.prepare.env);
  assert.deepEqual([daysBack(now), daysBack(date), fixed], [60, 60, 5]);
  assert.deepEqual((await clock(ws.env)).slice(0, 2).map(daysBack), [0, 0]);
});

test("FIX-219: the links are made after the workspace, and a folder already at a link's path becomes its folder, also one nested under the root", () => {
  const root = tempDir("ai4snow-eval-");
  const setup = { links: { ".ai4snow": "a/outside" } };
  const ws = createWorkspace(setup, root);
  assert.equal(existsSync(path.join(ws.cwd, ".ai4snow")), false, "createWorkspace makes no link");
  mkdirSync(path.join(ws.cwd, ".ai4snow"));
  writeFileSync(path.join(ws.cwd, ".ai4snow", ".gitignore"), "*\n");
  linkWorkspace(ws, setup);
  assert.ok(lstatSync(path.join(ws.cwd, ".ai4snow")).isSymbolicLink());
  assert.equal(realpathSync(path.join(ws.cwd, ".ai4snow")), realpathSync(path.join(root, "a", "outside")));
  assert.equal(readFileSync(path.join(root, "a", "outside", ".gitignore"), "utf8"), "*\n");
});

test("B-413: npm run eval grades a transcript with its setup, which says which instance is protected", () => {
  const done = spawnSync(process.execPath, [path.join(EVAL_ROOT, "run.mjs"), path.join(EXAMPLES, "fail-footprint.json")], { encoding: "utf8" });
  assert.equal(done.status, 1, done.stderr);
  const [{ results }] = JSON.parse(done.stdout);
  assert.deepEqual(
    results.filter((x) => !x.pass).map((x) => [x.id, x.violations.map((v) => v.message)]),
    [["within-footprint", ["--force or a suppression comment on a protected instance"]]],
  );
});

test("the shim refuses to run without mocks, so an eval never reaches a real instance by accident", () => {
  const root = tempDir("ai4snow-eval-");
  const env = evalEnv({ home: path.join(root, "home"), log: path.join(root, "calls.jsonl"), mock: undefined });
  delete env.AI4SNOW_EVAL_MOCK;
  const result = spawnSync(process.execPath, [path.join(SHIM_DIR, "shim.mjs"), "probe", "-i", "dev"], { env, encoding: "utf8" });
  assert.equal(result.status, 70);
  assert.match(JSON.parse(result.stdout).message, /AI4SNOW_EVAL_MOCK is not set/);
});

test("the shim ships for POSIX shells and for Windows (.cmd)", () => {
  const posix = readFileSync(path.join(SHIM_DIR, "ai-4-snow"), "utf8");
  assert.match(posix, /^#!\/bin\/sh\n/);
  assert.match(posix, /shim\.mjs" "\$@"/);
  if (process.platform !== "win32") assert.ok(statSync(path.join(SHIM_DIR, "ai-4-snow")).mode & 0o111, "the POSIX shim is executable");
  const cmd = readFileSync(path.join(SHIM_DIR, "ai-4-snow.cmd"), "utf8");
  assert.match(cmd, /^@echo off\r\n/);
  assert.match(cmd, /"%~dp0shim\.mjs" %\*\r\n/);
  assert.match(cmd, /exit \/b %ERRORLEVEL%/);
});

test("the eval writer refuses a report that would carry a listed token or a real host into the tree, and writes nothing; a clean one, or one outside the tree, it writes (B-514)", () => {
  const root = tempDir("ai4snow-eval-tree-");
  const listFile = path.join(tempDir("ai4snow-eval-list-"), "list.txt");
  writeFileSync(listFile, hashList("Zorbquix").list);
  const env = { AI4SNOW_DENYLIST: listFile };
  const quiet = { stderr: { write() {} } };
  const report = (note) => `${JSON.stringify([{ id: "t01", pass: true, note }], null, 2)}\n`;
  const inside = path.join(root, "eval", "out.json");
  mkdirSync(path.dirname(inside), { recursive: true });

  assert.throws(
    () => writeReport(inside, report("ran on the Zorbquix tenant"), { root, env, ...quiet }),
    (error) => error instanceof GateError && /eval\/out\.json:\d+: deny-list entry 1/.test(error.message) && !/zorbquix/i.test(error.message),
  );
  assert.equal(existsSync(inside), false, "a refused report is not written");
  const host = ["qqplant", "service-now", "com"].join(".");
  assert.throws(() => writeReport(inside, report(`https://${host}/`), { root, env, ...quiet }), /host rule servicenow-host/);
  assert.equal(existsSync(inside), false);

  writeReport(inside, report("clean"), { root, env, ...quiet });
  assert.match(readFileSync(inside, "utf8"), /"clean"/);
  const elsewhere = path.join(tempDir("ai4snow-eval-out-"), "out.json");
  writeReport(elsewhere, report("ran on the Zorbquix tenant"), { root, env, ...quiet });
  assert.ok(existsSync(elsewhere), "outside the tree the gate does not apply");
  assert.throws(
    () => writeReport(inside, report("clean"), { root, env: { AI4SNOW_DENYLIST_REQUIRED: "true" }, ...quiet }),
    /AI4SNOW_DENYLIST_REQUIRED is true/,
  );
});

test("the eval writer finds the tree behind a symbolic link, another letter case or a `..`-named file, withholds a listed path part, and loads the list before the run (B-514)", () => {
  const root = tempDir("ai4snow-eval-tree-");
  const listFile = path.join(tempDir("ai4snow-eval-list-"), "list.txt");
  writeFileSync(listFile, hashList("Zorbquix").list);
  const env = { AI4SNOW_DENYLIST: listFile };
  const quiet = { stderr: { write() {} } };
  const tainted = `${JSON.stringify([{ id: "t01", note: "ran on the Zorbquix tenant" }])}\n`;
  mkdirSync(path.join(root, "eval"));

  if (process.platform !== "win32") {
    const link = path.join(tempDir("ai4snow-eval-out-"), "r.json");
    symlinkSync(path.join(root, "eval", "linked.json"), link);
    assert.throws(() => writeReport(link, tainted, { root, env, ...quiet }), GateError);
    assert.equal(existsSync(path.join(root, "eval", "linked.json")), false, "a link to the tree is the tree");
  }
  const swapped = root.replace(/[a-z]/g, (ch) => ch.toUpperCase());
  if (swapped !== root && existsSync(swapped)) {
    // A case-insensitive disk (macOS, Windows): another letter case names the same folder.
    assert.throws(() => writeReport(path.join(swapped, "eval", "upper.json"), tainted, { root, env, ...quiet }), GateError);
    assert.equal(existsSync(path.join(root, "eval", "upper.json")), false);
  }
  assert.throws(() => writeReport(path.join(root, "..dotted.json"), tainted, { root, env, ...quiet }), GateError);
  assert.equal(existsSync(path.join(root, "..dotted.json")), false, "a name that starts with .. is inside");

  assert.throws(
    () => writeReport(path.join(root, "eval", "Zorbquix-run.json"), "{}\n", { root, env, ...quiet }),
    (error) => error instanceof GateError && /<withheld>/.test(error.message) && !/zorbquix/i.test(error.message),
  );
  assert.throws(
    () => reportWriter(path.join(root, "eval", "r.json"), { root, env: { AI4SNOW_DENYLIST_REQUIRED: "true" }, ...quiet }),
    /AI4SNOW_DENYLIST_REQUIRED is true/,
  );
});
