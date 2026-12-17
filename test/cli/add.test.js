import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { commandNames } from "../../build/cli.js";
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
