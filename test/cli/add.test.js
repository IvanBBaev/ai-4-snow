import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { commandNames } from "../../build/cli.js";
import { addInstance, describeInstances, normalizeBaseUrl, profileHost } from "../../build/config.js";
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
    assert.match(out.json.hint, /^the user adds it with another host name of that instance, .*or removes instance "a" first/);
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
        assert.match(out.json.hint, /^the user points one of the two profiles at another host name of its instance, .*or removes one of them/, name);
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

test("a file the file system opens under a profile's name but named otherwise, b.ENV or a Kelvin sign's K.env, is no profile for any command (review round 1)", async (t) => {
  const env = testEnv();
  mkdirSync(env.AI4SNOW_HOME, { recursive: true });
  if (!caseInsensitive(env.AI4SNOW_HOME)) return t.skip("a case-sensitive file system opens no b.ENV as b.env");
  writeInstance(env, "a", { host: "dev.example.com", customDomain: true });
  writeInstance(env, "b", { host: "dev-example.com", customDomain: true });
  writeInstance(env, "k", { host: "dev-example.com.", customDomain: true });
  const dir = path.join(env.AI4SNOW_HOME, "instances");
  renameSync(path.join(dir, "b.env"), path.join(dir, "b.ENV"));
  renameSync(path.join(dir, "k.env"), path.join(dir, "\u212a.env"));
  // Where the file system folds a Kelvin sign as APFS does, its file opens as k.env.
  const names = ["b", ...(existsSync(path.join(dir, "k.env")) ? ["k"] : [])];
  const listed = await runCli(["instances"], { env });
  assert.equal(listed.exit, 0, listed.stderr);
  assert.deepEqual(
    listed.json.instances.map(({ name }) => name),
    ["a"],
  );
  for (const name of names) {
    for (const argv of [
      ["kb", "status", "-i", name],
      ["probe", "-i", name],
      ["use", name],
    ]) {
      const out = await runCli(argv, { env });
      assert.equal(out.exit, 64, argv.join(" "));
      assert.equal(out.json.failure, "config", argv.join(" "));
      assert.match(out.json.message, new RegExp(`^(Unknown instance|No instance) "${name}"`), argv.join(" "));
      assert.match(out.json.hint, new RegExp(`opens as ${name}\\.env but is not named so.*: the user renames it$`), argv.join(" "));
    }
  }
});

test("a name that differs from its profile's only by case is refused with the profile's name, on every file system", async () => {
  const env = testEnv();
  writeInstance(env, "dev", { host: "dev.example.com", customDomain: true });
  const out = await runCli(["kb", "status", "-i", "DEV"], { env });
  assert.equal(out.exit, 64, out.stderr);
  assert.match(out.json.message, /^Unknown instance "DEV"\. Known: dev/);
  assert.match(out.json.hint, /the profile is "dev"/);
  // use takes names in lower case: a profile whose file has capitals is one the user renames (review round 2).
  writeFileSync(path.join(env.AI4SNOW_HOME, "instances", "Prod.env"), "SN_INSTANCE=prod.example.com\nSN_USER=a\nSN_PASSWORD=pw\nSN_CUSTOM_DOMAIN=true\n");
  const used = await runCli(["use", "Prod"], { env });
  assert.equal(used.exit, 64, used.stderr);
  assert.match(used.json.message, /^No instance "prod" in /);
  assert.match(used.json.hint, /^the user renames the file Prod\.env in .* to prod\.env: use takes names in lower case$/);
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
  // A quote the profile's parser strips around a whole value stays part of the host.
  ['"dev.example.com"', '"dev.example.com"', true],
  ["'dev.example.com'", "'dev.example.com'", true],
];

test("add writes every host form it takes so that every loader reads it back as the same host, with the port or without (review round 1)", () => {
  for (const [given, host, customDomain] of FORMS) {
    // A home of its own: two forms of different hosts may share a key, which add refuses (FIX-245).
    const env = testEnv();
    for (const [index, form] of [given, given.replace(/(\/?)$/, ":443$1")].entries()) {
      if (form.startsWith("dev1:")) continue; // a bare instance name takes no port
      const name = `p${index}`;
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

test("a profile that names a custom domain without a dot or a scheme, as an older add wrote it, makes every command but doctor refuse; doctor reports it; the value never shows", async () => {
  const env = testEnv();
  writeInstance(env, "a", { host: "dev.example.com", customDomain: true });
  // What an older `add --custom-domain --host https://s3cretvalue` wrote: every reader took it as the instance s3cretvalue under service-now.com.
  writeInstance(env, "old", { host: "s3cretvalue", customDomain: true });
  for (const name of commandNames()) {
    const out = await runCli([...name.split(" "), ...(/^agent (un)?install$/.test(name) ? ["--dry-run"] : [])], { env });
    assert.ok(!`${out.stdout}${out.stderr}`.includes("s3cretvalue"), `${name}: the value is never shown`);
    if (name === "doctor") {
      const check = out.json.checks.find((c) => c.check === "profile" && c.instance === "old");
      assert.deepEqual([check.status, out.exit], ["fail", 64], "doctor runs on and reports it");
      assert.match(check.detail, /^SN_INSTANCE names a custom domain without a dot or a scheme/);
      assert.match(check.hint, /^the user writes the host's full URL into SN_INSTANCE: .*SN_INSTANCE=https:\/\/intranet/);
      continue;
    }
    assert.equal(out.exit, 64, `${name}: ${out.stderr}`);
    assert.equal(out.json?.failure, "config", name);
    assert.match(out.json.message, /^Instance "old": SN_INSTANCE names a custom domain without a dot or a scheme/, name);
    assert.match(out.json.hint, /^the user writes the host's full URL into SN_INSTANCE: .*SN_INSTANCE=https:\/\/intranet.* \(.*old\.env\)$/, name);
  }
});

test("add refuses a custom domain given without a dot or a scheme and writes nothing", async () => {
  const env = testEnv();
  const out = await runCli(["add", "x", "--host", "intranet", "--custom-domain", "--user", "admin"], { env });
  assert.equal(out.exit, 64, out.stderr);
  assert.equal(out.json.failure, "config");
  assert.match(out.json.message, /^--host names a custom domain without a dot or a scheme/);
  assert.match(out.json.hint, /--host https:\/\/<host> for a custom domain/);
  assert.equal(existsSync(path.join(env.AI4SNOW_HOME, "instances", "x.env")), false);
});

test("a profile or --host that names an IPv6 address without a scheme is refused with a message that names the address, not a host under service-now.com (FIX-247)", async () => {
  for (const host of ["[2001:DB8:0::1]", "2001:db8::1", "[::1]", "::1", "[::1]:443", "[2001:db8::1]:8443"]) {
    const address = host.includes("2001") ? "2001:db8::1" : "::1";
    const env = testEnv();
    writeInstance(env, "a", { host: "dev.example.com", customDomain: true });
    writeInstance(env, "v6", { host, customDomain: true });
    const out = await runCli(["instances"], { env });
    assert.equal(out.exit, 64, `${host}: ${out.stderr}`);
    assert.equal(out.json.failure, "config", host);
    assert.equal(
      out.json.message,
      `Instance "v6": SN_INSTANCE names the IPv6 address [${address}] without a scheme, which no reader takes as a host: an IPv6 address is read only with its https://. No command but doctor runs while it is configured`,
      host,
    );
    assert.match(
      out.json.hint,
      new RegExp(`^the user writes the address's full URL into SN_INSTANCE: SN_INSTANCE=https://\\[${address}\\] \\(.*v6\\.env\\)$`),
      host,
    );
    assert.doesNotMatch(`${out.json.message} ${out.json.hint}`, /service-now\.com/, host);
    const doctor = await runCli(["doctor"], { env });
    const check = doctor.json.checks.find((c) => c.check === "profile" && c.instance === "v6");
    assert.equal(check.status, "fail", host);
    assert.match(check.detail, new RegExp(`^SN_INSTANCE names the IPv6 address \\[${address}\\] without a scheme`), host);

    const added = await runCli(["add", "x", "--host", host, "--custom-domain", "--user", "admin"], { env: testEnv() });
    assert.equal(added.exit, 64, `${host}: ${added.stderr}`);
    assert.equal(added.json.failure, "config", host);
    assert.match(added.json.message, new RegExp(`^--host names the IPv6 address \\[${address}\\] without a scheme`), host);
    assert.equal(added.json.hint, `give the address's full URL: --host https://[${address}]`, host);
  }
  // With its scheme, the address is read as itself.
  assert.equal(normalizeBaseUrl("https://[2001:DB8:0::1]", { customDomain: true }), "https://[2001:db8::1]");
});
