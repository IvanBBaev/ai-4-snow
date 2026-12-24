import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkNodeFlags, checkNodeVersion, checkWatchMode, MIN_NODE, NODE_FLAGS } from "../build/node-guard.js";
import { runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { uninstrumentedEnv } from "./support/timing.mjs";
import { tempDir } from "./support/tmp.mjs";

const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "build", "bin.js");

test("the built bin prints the same help as main", async () => {
  const env = testEnv();
  const spawned = spawnSync(process.execPath, [bin, "--help"], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } });
  assert.equal(spawned.status, 0, spawned.stderr);
  assert.match(spawned.stdout, /^ai-4-snow — human-controlled, instance-aware ServiceNow access for AI coding agents\n/);
  assert.equal(spawned.stdout, (await runCli(["--help"], { env })).stdout);
});

test("the version guard refuses Node below the floor with the exit-64 envelope", () => {
  assert.equal(MIN_NODE, "22.13.0");
  const failure = checkNodeVersion("20.11.0");
  assert.deepEqual({ ...failure, message: undefined }, { v: 1, command: "bin", ok: false, failure: "usage", message: undefined });
  assert.match(failure.message, /needs Node 22\.13\.0 or newer; this is Node 20\.11\.0/);
  assert.ok(checkNodeVersion("22.12.0"));
  assert.ok(checkNodeVersion("v12.22.12"));
  for (const ok of ["22.13.0", "22.20.1", "23.0.0", "24.15.0", "v26.1.0"]) assert.equal(checkNodeVersion(ok), undefined, ok);
});

test("the bin passes node's own flags in: an allowed one reaches the protected refusal, any other is refused at start-up (OD-30, FIX-017)", () => {
  const env = testEnv();
  writeInstance(env, "prod", { protected: true });
  const script = path.join(tempDir("ai4snow-bin-"), "q.js");
  writeFileSync(script, "return 1;");
  const guard = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "support", "fetch-guard.mjs")).href;
  const argv = ["run", script, "-i", "prod", "--allow-protected", "--reason", "the user confirmed in chat", "--ticket", "CHG0000001"];
  // AI4SNOW_TRANSPORT=fetch: should a refusal ever fail, the guard (loaded through NODE_OPTIONS) stops the request.
  const run = (flags) =>
    spawnSync(process.execPath, [...flags, bin, ...argv], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, ...env, AI4SNOW_TRANSPORT: "fetch", NODE_OPTIONS: `--import=${guard}` },
    });
  const allowed = run(["--use-openssl-ca"]);
  assert.equal(allowed.status, 64, allowed.stdout);
  const json = JSON.parse(allowed.stdout);
  assert.equal(json.failure, "config");
  assert.match(json.message, /node started with --use-openssl-ca \(/);
  // Before FIX-017 the CLI refused `node --import … bin.js` on a protected profile only; now the bin refuses it first, on every one.
  const refused = run(["--import", guard]);
  assert.equal(refused.status, 64, refused.stdout);
  const envelope = JSON.parse(refused.stdout);
  assert.deepEqual([envelope.command, envelope.failure], ["bin", "usage"]);
  assert.match(envelope.message, /^node was started with --import, which ai-4-snow refuses before it reads anything/);
  for (const output of [allowed, refused]) assert.doesNotMatch(output.stdout + output.stderr, /fetch-guard/, "the flag's value is never shown");
});

/**
 * Whether `stdout` holds `line`, the refusal's envelope with its line break, as the bin wrote it
 * (FIX-129). V8 prints its trace to the same stdout through a buffer of its own, and the trace
 * shows the envelope too, as an argument of the calls that write it: one of those copies can be
 * cut by the buffer's end, with the written envelope inside it. A copy proves nothing: the trace
 * puts a quote before it and never a line break after it. So the line counts where it is whole
 * with its break; where no quote precedes it, the trace may also start before the break, or stand
 * once inside the envelope, as text with a line break, which every trace line has and no envelope.
 */
function holdsWritten(stdout, line) {
  if (stdout.includes(line)) return true;
  for (let at = stdout.indexOf(line[0]); at >= 0; at = stdout.indexOf(line[0], at + 1)) {
    if (stdout[at - 1] === '"') continue;
    let same = 1;
    while (same < line.length && stdout[at + same] === line[same]) same++;
    if (same >= line.length - 1) return true;
    const rest = stdout.indexOf(line.slice(same), at + same);
    if (rest >= 0 && stdout.slice(at + same, rest).includes("\n")) return true;
  }
  return false;
}

/** The part of `stdout` around its envelopes, for a failure's message: from before the first start to after the last. */
function aroundEnvelope(stdout) {
  const start = '{"v":1,"command":"bin"';
  const first = stdout.indexOf(start);
  if (first < 0) return `no envelope in ${stdout.length} characters, which end ${JSON.stringify(stdout.slice(-500))}`;
  const from = Math.max(0, first - 200);
  return `${stdout.length} characters, from ${from}: ${JSON.stringify(stdout.slice(from, Math.min(stdout.lastIndexOf(start) + 1_000, from + 12_000)))}`;
}

test("FIX-129: the trace case reads the written envelope around planted trace text, and no copy of it in the trace, nor a wrong one", () => {
  const line = `${JSON.stringify(checkNodeFlags(["--trace"]))}\n`;
  const shown = line.slice(0, -1);
  // How V8's --trace shows the envelope: what asciiJson returns, then the argument of each call that writes it.
  const trace =
    `   5:     } -> 0x2a24a5f525b1 <String[${shown.length}]: "${shown}">\n` +
    `   5:     ~Writable.write+0(this=0x2a24a5f4c8c9 <Socket map = 0x9c69b3d7a1>, 0x2a24a5f528c1 <String[${line.length}]: c"${shown}\\n">) {\n`;
  const after = "  11:           } -> 0\n";
  assert.ok(holdsWritten(line, line), "no trace");
  assert.ok(holdsWritten(trace + line + after, line), "between the trace's lines");
  // The nightly's failure: the trace's buffer ends inside a copy, and the written envelope follows there.
  for (let cut = 0; cut <= trace.length; cut++) {
    assert.ok(holdsWritten(trace.slice(0, cut) + line + trace.slice(cut) + after, line), `the trace cut at ${cut}`);
  }
  for (let cut = 1; cut < line.length; cut++) {
    assert.ok(holdsWritten(trace + line.slice(0, cut) + after + line.slice(cut) + after, line), `trace text inside the envelope at ${cut}`);
  }
  for (const [what, stdout] of [
    ["nothing", ""],
    ["the trace's copies alone", trace + after],
    ["a cut envelope", trace + line.slice(0, 200) + "\n" + after],
    ["another flag's", trace + `${JSON.stringify(checkNodeFlags(["--trace-gc"]))}\n` + after],
    ["another failure", trace + line.replace('"usage"', '"config"') + after],
    ["ok", trace + line.replace('"ok":false', '"ok":true') + after],
    ["one more field", trace + line.replace('"ok"', '"ran":"no","ok"') + after],
    ["no hint", trace + line.replace(/,"hint":.*(?=\})/, "") + after],
  ]) {
    assert.ok(!holdsWritten(stdout, line), what);
  }
});

test("FIX-017: node's own flags outside the allow-list exit 64 before any profile is read, on every command; none or an allowed one starts the CLI", () => {
  const env = testEnv();
  const home = tempDir("ai4snow-bin-home-");
  const password = `CANARY-${randomBytes(8).toString("hex")}`;
  writeInstance(env, "dev", { password });
  writeInstance(env, "prod", { password, protected: true });
  const spawn = (flags, args) =>
    spawnSync(process.execPath, [...flags, bin, ...args], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, ...env, HOME: home, USERPROFILE: home },
      maxBuffer: 256 * 1024 * 1024,
    });
  // V8's --trace prints every call with its arguments to stdout: a profile's password among them, from its parse on.
  for (const [flags, named, commands] of [
    [["--trace"], "--trace", [["doctor"], ["instances"], ["run", "-i", "prod", "-"]]],
    [["-trace"], "-trace", [["doctor"]]],
    [["--trace-deopt-verbose"], "--trace-deopt-verbose", [["doctor"]]],
  ]) {
    for (const args of commands) {
      const label = `${flags.join(" ")} ${args.join(" ")}`;
      const out = spawn(flags, args);
      assert.equal(out.status, 64, label);
      assert.ok(!out.stdout.includes(password) && !out.stderr.includes(password), `${label}: the password is never printed`);
      // The trace cannot touch the exit code or stderr; on stdout its text can cut the envelope's line.
      const refusal = checkNodeFlags(flags);
      assert.deepEqual([refusal.command, refusal.ok, refusal.failure], ["bin", false, "usage"], label);
      assert.ok(refusal.message.startsWith(`node was started with ${named}, `), `${label}: ${refusal.message}`);
      assert.match(refusal.hint, /^run ai-4-snow without node flags/);
      assert.ok(out.stderr.includes(`ai-4-snow: ${refusal.message}; ${refusal.hint}\n`), `${label}: ${out.stderr.slice(0, 2_000)}`);
      assert.ok(holdsWritten(out.stdout, `${JSON.stringify(refusal)}\n`), `${label}: the envelope is on stdout: ${aroundEnvelope(out.stdout)}`);
    }
  }
  for (const flags of [[], ["--enable-source-maps"], ["--max-old-space-size=4096", "--no-warnings"]]) {
    const out = spawn(flags, ["doctor"]);
    const json = JSON.parse(out.stdout);
    assert.equal(json.command, "doctor", `${flags.join(" ")}: the CLI ran`);
    assert.ok(!out.stdout.includes(password) && !out.stderr.includes(password));
  }
});

test("FIX-017: the start-up allow-list reads names as Node does and never shows a value", () => {
  assert.equal(checkNodeFlags([]), undefined);
  for (const allowed of [
    ["--max-old-space-size=4096"],
    ["--max_old_space_size=4096"],
    ["--dns-result-order", "ipv4first"],
    ["--use-system-ca", "--no-deprecation"],
  ]) {
    assert.equal(checkNodeFlags(allowed), undefined, allowed.join(" "));
  }
  for (const [execArgv, named] of [
    [["--import=./secret-hook.mjs"], "--import"],
    [["-r", "./secret-hook.js"], "-r"],
    [["-r./secret-hook.js"], "-r"],
    [["-heap_snapshot_on_oom"], "-heap-snapshot-on-oom"],
    [["--stack-size=65500"], "--stack-size"],
    [["--report-on-process-timeout", "--process-timeout=1s"], "--report-on-process-timeout, --process-timeout"],
    [["--enable-source-maps", "--trace", "--trace"], "--trace"],
  ]) {
    const failure = checkNodeFlags(execArgv);
    assert.ok(failure.message.startsWith(`node was started with ${named}, `), `${execArgv.join(" ")}: ${failure.message}`);
    assert.doesNotMatch(JSON.stringify(failure), /secret-hook|ipv4first|1s\b/);
  }
  assert.ok(NODE_FLAGS.every((flag) => flag.startsWith("--")));
});

const support = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "support");
const preload = (file) => `--import=${pathToFileURL(path.join(support, file)).href}`;

/** Runs the bin in node's watch mode until the watcher reports the first run's end (60 s at most), then stops the watcher. */
async function watchOnce(flags, args, env) {
  const watcher = spawn(process.execPath, [...flags, bin, ...args], { env: uninstrumentedEnv(env), stdio: ["ignore", "pipe", "pipe"] });
  const exited = new Promise((resolve) => watcher.once("exit", resolve));
  let stdout = "";
  let stderr = "";
  watcher.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
  watcher.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  const deadline = Date.now() + 60_000;
  while (!/(?:Completed|Failed) running /.test(stdout) && watcher.exitCode === null && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  watcher.kill();
  await exited;
  return { stdout, stderr };
}

function watchSetup() {
  const env = testEnv();
  writeInstance(env, "dev");
  writeInstance(env, "prod", { protected: true });
  const script = path.join(tempDir("ai4snow-bin-"), "q.js");
  writeFileSync(script, "return 1;");
  return {
    env,
    watched: tempDir("ai4snow-watched-"),
    confirmed: ["run", script, "-i", "prod", "--allow-protected", "--reason", "the user confirmed in chat", "--ticket", "CHG0000001"],
    write: ["run", script, "-i", "dev", "--write", "--reason", "the user asked"],
  };
}

async function assertWatchRefused(label, flags, args, env, nodeOptions = "") {
  // The fetch guard fails any request; watched-exit.mjs prints the exit code of the process the watcher runs.
  const { stdout, stderr } = await watchOnce(flags, args, {
    PATH: process.env.PATH,
    ...env,
    AI4SNOW_TRANSPORT: "fetch",
    NODE_OPTIONS: `${nodeOptions}${preload("fetch-guard.mjs")} ${preload("watched-exit.mjs")}`,
  });
  assert.match(stdout, /^watched process exited with 64$/m, `${label}: ${stdout}${stderr}`);
  const envelope = JSON.parse(stdout.split("\n").find((text) => text.startsWith('{"v":1,"command":"bin"')) ?? "{}");
  assert.deepEqual([envelope.ok, envelope.failure], [false, "usage"], label);
  assert.match(envelope.message, /^node runs ai-4-snow in watch mode \(WATCH_REPORT_DEPENDENCIES is set\)/, label);
  assert.match(envelope.hint, /without node's --watch or --watch-path/, label);
  assert.ok(stderr.includes("ai-4-snow: node runs ai-4-snow in watch mode"), label);
  assert.doesNotMatch(`${stdout}${stderr}`, /network disabled in tests/, `${label}: no request`);
}

test("FIX-017: watch mode, whose flags node removes from the process it reruns, exits 64 there before any request, on every profile", async () => {
  const { env, watched, confirmed, write } = watchSetup();
  // Each change to a watched file would repeat a confirmed protected run without a new confirmation, or a write.
  await assertWatchRefused("--watch-path=<dir>, a confirmed protected run", [`--watch-path=${watched}`], confirmed, env);
  await assertWatchRefused("--watch-path <dir>, run --write", ["--watch-path", watched], write, env);
  await assertWatchRefused("--watch, run --write", ["--watch"], write, env);
});

test(
  "FIX-017: on Node 26, watch mode from NODE_OPTIONS, which node removes there too, exits 64 before any request",
  { skip: Number(process.versions.node.split(".")[0]) < 26 && "Node 26 and later take --watch-path in NODE_OPTIONS" },
  async () => {
    const { env, watched, confirmed } = watchSetup();
    await assertWatchRefused("NODE_OPTIONS=--watch-path=<dir>, a confirmed protected run", [], confirmed, env, `--watch-path=${watched} `);
  },
);

test("FIX-017: watch mode shows only in WATCH_REPORT_DEPENDENCIES, refused whatever its value", () => {
  assert.equal(checkWatchMode({}), undefined);
  for (const value of ["1", ""]) {
    const failure = checkWatchMode({ WATCH_REPORT_DEPENDENCIES: value });
    assert.deepEqual([failure.v, failure.command, failure.ok, failure.failure], [1, "bin", false, "usage"], JSON.stringify(value));
  }
});
