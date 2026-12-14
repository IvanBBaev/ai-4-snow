import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { EXIT } from "../../build/errors.js";
import { writeKnowledge } from "../../build/knowledge/store.js";
import { CLOSED_STDOUT, runCli, testEnv, writeInstance, dataDir } from "../support/cli.mjs";
import { fakeFetch, scriptError, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { plausible } from "../support/knowledge.mjs";
import { tempDir } from "../support/tmp.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const bin = path.join(root, "build", "bin.js");

const LOGIN_PAGE = { body: '<form action="login.do"><input name="user_password"></form>' };
const AUTH_FAIL = { "POST login.do": LOGIN_PAGE, "GET sys.scripts.do": LOGIN_PAGE, "GET logout.do": { body: "" } };
const SCRIPT_ERROR = scriptError({ message: "bad", line: 2 });
/** Stderr's lines without B-023's early line, which a run or probe prints once its POST is handed over. */
const failureLines = (stderr) =>
  stderr
    .trim()
    .split("\n")
    .filter((line) => !/^ai-4-snow: (run|probe) \S+ sent at \d\d:\d\d:\d\dZ; waiting up to \d+ s\. /.test(line));

const KNOWLEDGE = {
  info: { instanceName: "dev1", build: "glide-test", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "", discoveredBy: "admin" },
  warnings: [],
  datasets: {
    tables: [["t1", "incident", "Incident", "", "global", "0"]],
    fields: [["incident", "caller_id", "Caller", "reference", "sys_user", "32", "0", "0", "1", "0", "global"]],
  },
};

/** A config folder with dev (ready), prod (protected), broken (bad host) and script files. */
function fixture({ knowledge = false } = {}) {
  const env = testEnv();
  writeInstance(env, "dev");
  writeInstance(env, "prod", { protected: true });
  writeInstance(env, "broken", { host: "https://exa mple.com" });
  if (knowledge) writeKnowledge("dev", "dev1.service-now.com", plausible(KNOWLEDGE), 1, dataDir(env));
  const dir = tempDir("ai4snow-scripts-");
  const files = { ok: path.join(dir, "ok.js"), empty: path.join(dir, "empty.js"), missing: path.join(dir, "missing.js"), dir: path.join(dir, "sub") };
  writeFileSync(files.ok, "return 1;");
  writeFileSync(files.empty, "  \n");
  mkdirSync(files.dir);
  return { env, files };
}

// [name, argv(files), fake answers | null, expected exit, expected failure, stdout kind]
const CASES = [
  ["help", () => ["--help"], null, 0, undefined, "text"],
  ["guide", () => ["guide"], null, 0, undefined, "text"],
  ["instances", () => ["instances"], null, 0, undefined, "json"],
  ["add", () => ["add", "qa", "--host", "qa1", "--user", "a"], null, 0, undefined, "json"],
  ["add without host", () => ["add", "qa"], null, 64, "usage", "json"],
  ["add custom domain without flag", () => ["add", "qa", "--host", "sn.example.com", "--user", "a"], null, 64, "config", "json"],
  ["add custom domain", () => ["add", "qa", "--host", "sn.example.com", "--user", "a", "--custom-domain"], null, 0, undefined, "json"],
  ["add device name", () => ["add", "con", "--host", "dev1", "--user", "a"], null, 64, "config", "json"],
  ["use", () => ["use", "dev"], null, 0, undefined, "json"],
  ["use without name", () => ["use"], null, 64, "usage", "json"],
  ["use unknown", () => ["use", "ghost"], null, 64, "config", "json"],
  ["unknown command", () => ["frobnicate"], null, 64, "usage", "json"],
  ["unknown flag", () => ["run", "--bogus"], null, 64, "usage", "json"],
  ["run ok", (f) => ["run", f.ok, "-i", "dev"], scriptsBackground(scriptResult(1)), 0, undefined, "json"],
  ["run script error", (f) => ["run", f.ok, "-i", "dev"], scriptsBackground(SCRIPT_ERROR), 1, "script", "json"],
  ["run csrf", (f) => ["run", f.ok, "-i", "dev"], scriptsBackground({ body: "not authorized" }), 2, "csrf", "json"],
  ["run auth", (f) => ["run", f.ok, "-i", "dev"], AUTH_FAIL, 2, "auth", "json"],
  ["run missing file", (f) => ["run", f.missing, "-i", "dev"], {}, 64, "input", "json"],
  ["run directory", (f) => ["run", f.dir, "-i", "dev"], {}, 64, "input", "json"],
  ["run empty script", (f) => ["run", f.empty, "-i", "dev"], {}, 64, "input", "json"],
  ["run unknown instance", (f) => ["run", f.ok, "-i", "ghost"], {}, 64, "config", "json"],
  ["run invalid host", (f) => ["run", f.ok, "-i", "broken"], {}, 64, "config", "json"],
  ["run no instance", (f) => ["run", f.ok], {}, 64, "config", "json"],
  ["run bad scope", (f) => ["run", f.ok, "-i", "dev", "--scope", "x"], {}, 64, "usage", "json"],
  ["run bad timeout", (f) => ["run", f.ok, "-i", "dev", "--timeout", "0"], {}, 64, "usage", "json"],
  ["run protected", (f) => ["run", f.ok, "-i", "prod"], {}, 3, "protected", "json"],
  ["probe protected", () => ["probe", "-i", "prod"], {}, 3, "protected", "json"],
  ["probe ok", () => ["probe", "-i", "dev"], scriptsBackground(undefined), 0, undefined, "json"],
  ["probe auth", () => ["probe", "-i", "dev"], AUTH_FAIL, 2, "auth", "json"],
  ["discover protected", () => ["discover", "-i", "prod"], {}, 3, "protected", "json"],
  ["discover auth", () => ["discover", "-i", "dev"], AUTH_FAIL, 2, "auth", "json"],
  ["kb status", () => ["kb", "status", "-i", "dev"], null, 0, undefined, "json"],
  ["kb without subcommand", () => ["kb", "-i", "dev"], null, 64, "usage", "json"],
  ["kb status path traversal", () => ["kb", "status", "-i", "../../etc"], null, 64, "config", "json"],
  ["kb table without knowledge", () => ["kb", "table", "incident", "-i", "dev"], null, 64, "knowledge", "json"],
  ["kb table", () => ["kb", "table", "incident", "-i", "dev"], null, 0, undefined, "text", { knowledge: true }],
  ["kb table unknown", () => ["kb", "table", "nope", "-i", "dev"], null, 64, "knowledge", "json", { knowledge: true }],
  ["kb search", () => ["kb", "search", "caller", "-i", "dev"], null, 0, undefined, "text", { knowledge: true }],
  ["kb path", () => ["kb", "path", "-i", "dev"], null, 0, undefined, "json", { knowledge: true }],
  ["kb path without knowledge", () => ["kb", "path", "-i", "dev"], null, 64, "knowledge", "json"],
  ["kb page", () => ["kb", "page", "tables/incident", "-i", "dev"], null, 0, undefined, "text", { knowledge: true }],
  ["kb page bad id", () => ["kb", "page", "../meta", "-i", "dev"], null, 64, "usage", "json", { knowledge: true }],
  ["kb pages build", () => ["kb", "pages", "build", "-i", "dev"], null, 0, undefined, "json", { knowledge: true }],
  ["kb pages without build", () => ["kb", "pages", "-i", "dev"], null, 64, "usage", "json", { knowledge: true }],
];

for (const [name, argv, answers, exit, failure, kind, setup] of CASES) {
  test(`exit contract: ${name} → ${exit}`, async () => {
    const { env, files } = fixture(setup);
    const instance = fakeFetch(answers ?? {});
    const out = await runCli(argv(files), { env, fetchImpl: instance.fetchImpl });
    assert.equal(out.exit, exit, out.stderr);
    assert.deepEqual(instance.unexpected, []);
    if (exit === EXIT.script) assert.equal(out.json.failure, "script");
    if (out.json?.failure === "script") assert.equal(exit, EXIT.script, "only a script failure returns 1");
    if (kind === "json") {
      assert.ok(out.json !== undefined, `stdout is one JSON document: ${out.stdout}`);
      if (failure) assert.equal(out.json.failure, failure);
    }
    if (exit === EXIT.notSent || exit === EXIT.usage || exit === EXIT.internal) {
      assert.equal(out.json.v, 1);
      assert.equal(out.json.ok, false);
      assert.equal(typeof out.json.command, "string");
      assert.equal(typeof out.json.message, "string");
      assert.equal(out.stderr.trim().split("\n").length, 1, out.stderr);
      assert.deepEqual(instance.calls, [], "a local error sends no request");
    }
    // B-023: a command whose POST went out printed the early line first (at the script's POST for run and probe --capabilities,
    // at the sign-in for a plain probe and doctor --online); one failure line follows it.
    if (exit !== EXIT.ok && !name.startsWith("discover")) assert.equal(failureLines(out.stderr).length, 1, out.stderr);
  });
}

test("add lower-cases the name; a second add differing only by case exits 64", async () => {
  const env = testEnv();
  const first = await runCli(["add", "Dev", "--host", "dev1", "--user", "a"], { env });
  assert.equal(first.exit, 0);
  assert.equal(first.json.instance, "dev");
  const second = await runCli(["add", "dev", "--host", "dev1", "--user", "a"], { env });
  assert.equal(second.exit, 64);
  assert.equal(second.json.failure, "config");
  assert.match(second.json.message, /Instance "dev" already exists/);
});

test("kb status with a path-traversal name exits 64 and reads nothing outside the knowledge folder", async () => {
  const env = testEnv();
  const outside = path.join(env.AI4SNOW_HOME, "outside");
  mkdirSync(outside);
  writeFileSync(path.join(outside, "meta.json"), "{}");
  const out = await runCli(["kb", "status", "-i", "../outside"], { env });
  assert.equal(out.exit, 64);
  assert.equal(out.json.failure, "config");
  assert.match(out.json.message, /Invalid instance name/);
});

test("add --custom-domain stores the flag and instances shows it", async () => {
  const env = testEnv();
  assert.equal((await runCli(["add", "corp", "--host", "sn.example.com", "--user", "a", "--custom-domain"], { env })).exit, 0);
  const { json } = await runCli(["instances"], { env });
  assert.equal(json.instances[0].customDomain, true);
  assert.equal(json.instances[0].host, "sn.example.com");
});

test("a missing script names the file and the fix; the command is reported", async () => {
  const { env, files } = fixture();
  const { json } = await runCli(["run", files.missing, "-i", "dev"], { env, fetchImpl: fakeFetch({}).fetchImpl });
  assert.deepEqual(Object.keys(json), ["v", "command", "ok", "failure", "message", "hint"]);
  assert.equal(json.command, "run");
  assert.match(json.message, /missing\.js: no such file/);
});

test("local read errors (ENOENT, EISDIR, EACCES) exit 64 with no request", { skip: process.platform === "win32" ? "POSIX permissions" : false }, async () => {
  const { env, files } = fixture();
  const locked = path.join(path.dirname(files.ok), "locked.js");
  writeFileSync(locked, "return 1;");
  chmodSync(locked, 0o000);
  const isRoot = process.getuid?.() === 0;
  for (const file of [files.missing, files.dir, ...(isRoot ? [] : [locked])]) {
    const instance = fakeFetch({});
    const out = await runCli(["run", file, "-i", "dev"], { env, fetchImpl: instance.fetchImpl });
    assert.equal(out.exit, 64, file);
    assert.equal(out.json.failure, "input");
    assert.deepEqual(instance.calls, []);
  }
  chmodSync(locked, 0o600);
});

test("an injected throw inside a handler exits 70 with the internal envelope", async () => {
  const { env } = fixture();
  const exploding = new Proxy(env, {
    get(target, key) {
      if (key === "AI4SNOW_INSTANCE") throw new Error("env exploded");
      return target[key];
    },
  });
  const out = await runCli(["instances"], { env: exploding });
  assert.equal(out.exit, 70);
  assert.deepEqual(out.json, { v: 1, command: "instances", ok: false, failure: "internal", message: "env exploded" });
  assert.equal(out.stderr.trim().split("\n").length, 1);
});

test("a closed stdout (EPIPE) does not change the exit code", async () => {
  const { env, files } = fixture();
  assert.equal((await runCli(["guide"], { env, stdoutSink: CLOSED_STDOUT })).exit, 0);
  assert.equal((await runCli(["instances"], { env, stdoutSink: CLOSED_STDOUT })).exit, 0);
  assert.equal((await runCli(["run", files.missing, "-i", "dev"], { env, stdoutSink: CLOSED_STDOUT })).exit, 64);
});

test("the real bin ignores EPIPE and maps escaped errors to 70", async () => {
  const env = { PATH: process.env.PATH, AI4SNOW_HOME: tempDir("ai4snow-bin-") };
  const child = spawn(process.execPath, [bin, "guide"], { env, stdio: ["ignore", "pipe", "ignore"] });
  child.stdout.destroy();
  const code = await new Promise((resolve) => child.on("close", resolve));
  assert.equal(code, 0);

  const preload = path.join(tempDir("ai4snow-preload-"), "boom.mjs");
  // Fires after main() has finished (the pending timer keeps the process alive), so the
  // handlers in bin.ts are installed whatever the module-loading timing.
  writeFileSync(preload, 'setTimeout(() => { throw new Error("escaped"); }, 500);\n');
  // Through NODE_OPTIONS: the bin refuses node's own --import at start-up (FIX-017).
  const crashed = spawnSync(process.execPath, [bin, "instances"], {
    env: { ...env, NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` },
    encoding: "utf8",
  });
  assert.equal(crashed.status, 70);
  assert.deepEqual(JSON.parse(crashed.stdout.trim().split("\n").at(-1)), { v: 1, command: "cli", ok: false, failure: "internal", message: "escaped" });
});

test("README and SKILL list exactly the codes of EXIT; exit 1 has its own row for a failed write (B-255)", () => {
  const codes = (file, header) => {
    const lines = readFileSync(path.join(root, file), "utf8").split("\n");
    const start = lines.findIndex((line) => line.startsWith(header));
    assert.ok(start >= 0, `${file} has the exit table`);
    const rows = [];
    for (const line of lines.slice(start + 2)) {
      const match = line.match(/^\| (\d+) \|/);
      if (!match) break;
      rows.push([Number(match[1]), line]);
    }
    const ones = rows.filter(([code]) => code === EXIT.script).map(([, line]) => line);
    assert.equal(ones.length, 2, `${file}: one exit-1 row for a failed write`);
    assert.match(ones[1], /writesMayHaveCommitted/, file);
    return [...new Set(rows.map(([code]) => code))].sort((a, b) => a - b);
  };
  const expected = Object.values(EXIT).sort((a, b) => a - b);
  assert.deepEqual(codes("README.md", "| Exit | Meaning |"), expected);
  assert.deepEqual(codes("skills/ai-4-snow/SKILL.md", "| Exit | `failure` | `ran` | Do |"), expected);
});
