import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { commandNames } from "../../build/cli.js";
import { addInstance, describeInstances, profileHost } from "../../build/config.js";
import { dataDir, runCli, testEnv, writeInstance } from "../support/cli.mjs";

// FIX-245: two profiles whose hosts differ never share an instance key. An IPv6 host is given with
// its scheme, the one form the CLI reads it in.
const PAIRS = [
  ["https://[2001:db8::1]", "https://[2001:db8:1::]"],
  ["dev.example.com", "dev-example.com"],
];

/** Every folder and file under `dir`, with its mtime and a file's bytes: what a refused command must leave as it was. */
function snapshot(dir, base = dir, out = {}) {
  out[`${path.relative(base, dir)}/`] = statSync(dir).mtimeMs;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) snapshot(file, base, out);
    else out[path.relative(base, file)] = `${statSync(file).mtimeMs} ${readFileSync(file, "base64")}`;
  }
  return out;
}

test("add refuses a host that is not another profile's host but has its instance key, naming both, and writes nothing", async () => {
  for (const [first, second] of PAIRS) {
    const env = testEnv();
    writeInstance(env, "a", { host: first, customDomain: true });
    const before = snapshot(env.AI4SNOW_HOME);
    const out = await runCli(["add", "b", "--host", second, "--user", "admin", "--custom-domain"], { env });
    assert.equal(out.exit, 64, out.stderr);
    assert.equal(out.json.failure, "config");
    assert.match(out.json.message, /^Instance "b"( on \S+)? would share its instance key with instance "a"( on \S+)?, a different host/);
    assert.match(out.json.hint, /remove instance "a" first/);
    assert.deepEqual(snapshot(env.AI4SNOW_HOME), before);
  }
});

test("a profiles folder that holds such a pair makes every command refuse before it reads or writes a store", async () => {
  // A store read or write would fail with EACCES on a folder no one may enter, never with the refusal.
  const locks = process.platform !== "win32" && process.getuid?.() !== 0;
  for (const [first, second] of PAIRS) {
    const env = testEnv();
    writeInstance(env, "a", { host: first, customDomain: true });
    writeInstance(env, "b", { host: second, customDomain: true });
    const data = dataDir(env);
    mkdirSync(path.join(data, "state"), { recursive: true });
    writeFileSync(path.join(data, "state", "kept"), "x");
    const before = snapshot(env.AI4SNOW_HOME);
    if (locks) chmodSync(data, 0o000);
    try {
      for (const name of commandNames()) {
        const out = await runCli([...name.split(" "), ...(/^agent (un)?install$/.test(name) ? ["--dry-run"] : [])], { env });
        assert.equal(out.exit, 64, `${name}: ${out.stderr}`);
        assert.equal(out.json?.failure, "config", name);
        assert.match(out.json.message, /^Instances "a"( on \S+)? and "b"( on \S+)? point at different hosts that share one instance key/, name);
        assert.match(out.json.hint, /point one of the two profiles at another host name of its instance, .*or remove one of them/, name);
      }
    } finally {
      if (locks) chmodSync(data, 0o700);
    }
    assert.deepEqual(snapshot(env.AI4SNOW_HOME), before);
  }
});

test("the same host in two profiles, written in another case, with the port or a trailing dot, keeps today's behaviour", async () => {
  const env = testEnv();
  writeInstance(env, "a", { host: "DEV.Example.com", customDomain: true });
  writeInstance(env, "b", { host: "dev.example.com:443", customDomain: true });
  writeInstance(env, "dot", { host: "dev.example.com.", customDomain: true });
  writeInstance(env, "v6", { host: "https://[2001:DB8:0::1]", customDomain: true });
  writeInstance(env, "v6b", { host: "https://[2001:db8::1]", customDomain: true });
  const listed = await runCli(["instances"], { env });
  assert.equal(listed.exit, 0, listed.stderr);
  assert.deepEqual(
    listed.json.instances.map(({ name, host }) => [name, host]),
    [
      ["a", "dev.example.com"],
      ["b", "dev.example.com"],
      ["dot", "dev.example.com."],
      ["v6", "[2001:db8::1]"],
      ["v6b", "[2001:db8::1]"],
    ],
  );
  const added = await runCli(["add", "c", "--host", "Dev.Example.COM", "--user", "admin", "--custom-domain"], { env });
  assert.equal(added.exit, 0, added.stderr);
});

/** True when the file system under `dir` finds `x.ENV` as `x.env`, as macOS and Windows do by default. */
function caseInsensitive(dir) {
  const probe = path.join(dir, "case-probe.ENV");
  writeFileSync(probe, "");
  try {
    return existsSync(path.join(dir, "case-probe.env"));
  } finally {
    rmSync(probe);
  }
}

test("a profile file whose extension is in another case, which the loaders open on a case-insensitive file system, counts too (review round 1)", async (t) => {
  const env = testEnv();
  mkdirSync(env.AI4SNOW_HOME, { recursive: true });
  if (!caseInsensitive(env.AI4SNOW_HOME)) return t.skip("a case-sensitive file system loads no b.ENV as profile b");
  writeInstance(env, "a", { host: "dev.example.com", customDomain: true });
  writeInstance(env, "b", { host: "dev-example.com", customDomain: true });
  const dir = path.join(env.AI4SNOW_HOME, "instances");
  renameSync(path.join(dir, "b.env"), path.join(dir, "b.ENV"));
  for (const argv of [["use", "b"], ["kb", "status", "-i", "b"], ["instances"]]) {
    const out = await runCli(argv, { env });
    assert.equal(out.exit, 64, argv.join(" "));
    assert.match(out.json.message, /^Instances "a" on dev\.example\.com and "b" on dev-example\.com point at different hosts/, argv.join(" "));
  }
  rmSync(path.join(dir, "a.env"));
  const added = await runCli(["add", "c", "--host", "dev.example.com", "--user", "admin", "--custom-domain"], { env });
  assert.equal(added.exit, 64, added.stderr);
  assert.match(added.json.message, /^Instance "c" on dev\.example\.com would share its instance key with instance "b" on dev-example\.com/);
  assert.equal(existsSync(path.join(dir, "c.env")), false);
});

// Every form of --host that add takes, and the host every loader reads back from the profile it writes.
const FORMS = [
  ["dev1", "dev1.service-now.com", false],
  ["DEV1.Service-Now.COM", "dev1.service-now.com", false],
  ["https://dev1.service-now.com/", "dev1.service-now.com", false],
  ["acme.servicenowservices.com", "acme.servicenowservices.com", false],
  ["snow.example.com", "snow.example.com", true],
  ["dev.example.com.", "dev.example.com.", true],
  ["bücher.example", "xn--bcher-kva.example", true],
  ["10.0.0.1", "10.0.0.1", true],
  ["https://intranet", "intranet", true],
  ["https://[2001:DB8:0::1]", "[2001:db8::1]", true],
  ["[::ffff:192.0.2.1]", "[::ffff:c000:201]", true],
];

test("add writes every host form it takes so that every loader reads it back as the same host, with the port or without (review round 1)", () => {
  const env = testEnv();
  let index = 0;
  for (const [given, host, customDomain] of FORMS) {
    for (const form of [given, given.replace(/(\/?)$/, ":443$1")]) {
      if (form.startsWith("dev1:")) continue; // a bare instance name takes no port
      const name = `p${++index}`;
      addInstance(name, form, "admin", false, env, { customDomain });
      assert.equal(profileHost(name, env), host, form);
      const shown = describeInstances(env).find((instance) => instance.name === name);
      assert.deepEqual([shown.host, shown.problem], [host, undefined], form);
    }
  }
});

test(
  "a profiles folder that exists but cannot be listed makes every command but doctor refuse; doctor reports it",
  { skip: process.platform === "win32" || process.getuid?.() === 0 },
  async () => {
    const env = testEnv();
    writeInstance(env, "a", { host: "dev.example.com", customDomain: true });
    const dir = path.join(env.AI4SNOW_HOME, "instances");
    chmodSync(dir, 0o100);
    try {
      for (const name of commandNames()) {
        const out = await runCli([...name.split(" "), ...(/^agent (un)?install$/.test(name) ? ["--dry-run"] : [])], { env });
        if (name === "doctor") {
          assert.ok(Array.isArray(out.json.checks), "doctor runs on and reports");
          continue;
        }
        assert.equal(out.exit, 64, `${name}: ${out.stderr}`);
        assert.equal(out.json?.failure, "config", name);
        assert.match(out.json.message, /^The profiles folder .* cannot be listed \(EACCES\)/, name);
        assert.match(out.json.hint, /mode 0700/, name);
      }
    } finally {
      chmodSync(dir, 0o700);
    }
  },
);

test("add proposes a class for the host every loader reads back: a dotless custom host is no personal developer instance (review round 1)", async () => {
  const env = testEnv();
  const out = await runCli(["add", "qa", "--host", "https://dev12345", "--custom-domain", "--user", "admin"], { env, stdinIsTTY: true, stdin: "internal\n" });
  assert.equal(out.exit, 0, out.stderr);
  assert.match(out.stderr, /Class:/);
  assert.doesNotMatch(out.stderr, /personal developer instance/);
  assert.equal(profileHost("qa", env), "dev12345");
});
