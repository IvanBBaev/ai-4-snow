import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { tempDir } from "./support/tmp.mjs";
import {
  addInstance,
  ConfigError,
  describeInstances,
  listInstanceNames,
  loadInstance,
  loadProfileFlags,
  normalizeBaseUrl,
  parseEnvFile,
  parsePerfAllow,
  parseProtected,
  parseWrites,
  resolveInstanceName,
  setDefaultInstance,
} from "../build/config.js";

beforeEach(() => {
  process.env.AI4SNOW_HOME = tempDir("ai4snow-");
  delete process.env.AI4SNOW_INSTANCE;
});

test("normalises instance names, hosts and URLs to an https base URL", () => {
  assert.equal(normalizeBaseUrl("dev123"), "https://dev123.service-now.com");
  assert.equal(normalizeBaseUrl("dev123.service-now.com/"), "https://dev123.service-now.com");
  assert.equal(normalizeBaseUrl("https://dev123.service-now.com:443/"), "https://dev123.service-now.com");
  assert.equal(normalizeBaseUrl("x.servicenowservices.com"), "https://x.servicenowservices.com");
  assert.throws(() => normalizeBaseUrl("http://dev123.service-now.com"), ConfigError);
});

test("rejects userinfo, paths, queries, fragments and non-443 ports in hosts", () => {
  for (const host of [
    "dev1.service-now.com@evil.example",
    "https://dev1.service-now.com@evil.example",
    "https://user:pw@dev1.service-now.com",
    "https://x.service-now.com:8443",
    "x.service-now.com:80",
    "https://x.service-now.com/nav",
    "https://x.service-now.com/nav_to.do?uri=x",
    "https://x.service-now.com?a=1",
    "https://x.service-now.com#frag",
    "https://x.service-now.com\\@evil.example",
  ]) {
    assert.throws(() => normalizeBaseUrl(host), ConfigError, host);
  }
});

test("a rejected host is never echoed; a message shows at most a plain host name (FIX-014)", () => {
  const cases = [
    ["https://someone:s3cret@x.service-now.com", /^SN_INSTANCE must not contain user info/],
    ["http://someone:s3cret@x.service-now.com", /^SN_INSTANCE must not contain user info/],
    ["https://someone:s3/cret@x.service-now.com", /^SN_INSTANCE must not contain user info/],
    ["https://someone:s3cret", /^SN_INSTANCE is not a valid host or URL \(the value is not shown\)$/],
    ["someone:s3cret", /^SN_INSTANCE is not a valid host or URL \(the value is not shown\)$/],
    ["https://someone:s3cret%40x.acme.service-now.com", /^SN_INSTANCE is not a valid host or URL/],
    ["https://someone:12345", /^SN_INSTANCE must use the default https port 443 \(the value is not shown\)$/],
    ["https://x.service-now.com/oauth/s3cret", /^SN_INSTANCE must not contain a path, query or fragment; give the host only: x\.service-now\.com$/],
    ["https://x.service-now.com/?token=s3cret", /^SN_INSTANCE must not contain a path, query or fragment; give the host only: x\.service-now\.com$/],
    ["https://x.service-now.com#s3cret", /^SN_INSTANCE must not contain a path, query or fragment/],
    ["https://exa mple.com?token=s3cret", /^SN_INSTANCE is not a valid host or URL/],
    ["http://x.service-now.com?token=s3cret", /^SN_INSTANCE must be an https host \(the value is not shown\)$/],
    ["https://x.service-now.com:8443", /^SN_INSTANCE must use the default https port 443/],
    ["sn.example.com", /^SN_INSTANCE: host sn\.example\.com is not under/],
    ["s3cret!someone", /^SN_INSTANCE: host \(not shown\) is not under/],
    ["someone/s3cret", /^SN_INSTANCE must not contain a path, query or fragment; give the host only: \(not shown\)$/],
    ["someone#s3cret", /^SN_INSTANCE must not contain a path, query or fragment; give the host only: \(not shown\)$/],
    ["https://p\u00e4someone.example.com/x", /^SN_INSTANCE must not contain a path, query or fragment; give the host only: \(not shown\)$/],
    ["7.123456/x", /^SN_INSTANCE must not contain a path, query or fragment; give the host only: \(not shown\)$/],
    ["12.345678", /^SN_INSTANCE: host \(not shown\) is not under/],
    ["https://12345678", /^SN_INSTANCE: host \(not shown\) is not under/],
  ];
  for (const [host, expected] of cases) {
    assert.throws(
      () => normalizeBaseUrl(host),
      (error) => error instanceof ConfigError && expected.test(error.message) && !/someone|s3cret|12345/.test(`${error.message} ${error.hint ?? ""}`),
      host,
    );
  }
  assert.throws(
    () => addInstance("leak", "https://someone:s3cret@x.service-now.com", "admin", false),
    (error) => error instanceof ConfigError && /^--host must not contain user info/.test(error.message) && !/s3cret/.test(error.message),
  );
});

test("a host outside the ServiceNow domains needs the custom-domain flag", () => {
  for (const host of ["sn.example.com", "service-now.com", "x.service-now.com.evil.example", "x.service-now.com."]) {
    assert.throws(
      () => normalizeBaseUrl(host),
      (error) => error instanceof ConfigError && /--custom-domain/.test(error.hint),
      host,
    );
  }
  assert.equal(normalizeBaseUrl("sn.example.com", { customDomain: true }), "https://sn.example.com");
  assert.throws(() => addInstance("corp", "sn.example.com", "admin", false), ConfigError);
  const file = addInstance("corp", "sn.example.com", "admin", false, process.env, { customDomain: true });
  assert.match(readFileSync(file, "utf8"), /^SN_CUSTOM_DOMAIN=true$/m);
  writeFileSync(file, "SN_INSTANCE=sn.example.com\nSN_USER=admin\nSN_PASSWORD=pw\n");
  assert.throws(
    () => loadInstance("corp"),
    (error) => error instanceof ConfigError && /SN_CUSTOM_DOMAIN=true/.test(error.hint),
  );
  writeFileSync(file, "SN_INSTANCE=sn.example.com\nSN_USER=admin\nSN_PASSWORD=pw\nSN_CUSTOM_DOMAIN=true\n");
  assert.equal(loadInstance("corp").baseUrl, "https://sn.example.com");
  assert.deepEqual(
    describeInstances().map(({ name, host, customDomain }) => ({ name, host, customDomain })),
    [{ name: "corp", host: "sn.example.com", customDomain: true }],
  );
});

test("parses env files with quotes, comments and export", () => {
  assert.deepEqual(parseEnvFile("# c\nexport A=1\nB=\"two words\"\nC='x=y'\n"), { A: "1", B: "two words", C: "x=y" });
});

test("keeps several instances apart and needs an explicit choice", () => {
  addInstance("dev", "dev1.service-now.com", "admin", false);
  const prodFile = addInstance("prod", "prod1.service-now.com", "admin", true);
  assert.deepEqual(listInstanceNames(), ["dev", "prod"]);
  // Windows has no POSIX mode bits (owner-only ACLs come with B-104); there the file must exist.
  if (process.platform === "win32") assert.ok(statSync(prodFile).isFile());
  else assert.equal(statSync(prodFile).mode & 0o777, 0o600);
  assert.throws(() => resolveInstanceName(undefined), /No instance selected.*dev, prod/);
  assert.equal(resolveInstanceName("prod"), "prod");
  setDefaultInstance("dev");
  assert.equal(resolveInstanceName(undefined), "dev");
  process.env.AI4SNOW_INSTANCE = "prod";
  assert.equal(resolveInstanceName(undefined), "prod");
});

test("loads a complete instance and flags protection", () => {
  const file = addInstance("prod", "prod1", "admin", true);
  assert.throws(() => loadInstance("prod"), /missing SN_PASSWORD/);
  writeFileSync(file, "SN_INSTANCE=prod1\nSN_USER=admin\nSN_PASSWORD=secret\nSN_PROTECTED=true\n");
  const profile = loadInstance("prod");
  assert.equal(profile.baseUrl, "https://prod1.service-now.com");
  assert.equal(profile.protected, true);
});

test("rejects unknown and unsafe instance names", () => {
  assert.throws(() => loadInstance("nope"), /Unknown instance/);
  assert.throws(() => loadInstance("../etc"), /Invalid instance name/);
  assert.throws(() => addInstance("dev", "dev1", "a", false) && addInstance("dev", "dev1", "a", false), /already exists/);
});

test("rejects Windows device names on every OS", () => {
  for (const name of ["con", "CON", "prn", "aux", "Nul", "com0", "COM9", "lpt1", "lpt9"]) {
    assert.throws(() => addInstance(name, "dev1", "a", false), /reserved Windows device name/, name);
    assert.throws(() => resolveInstanceName(name), ConfigError, name);
  }
  assert.ok(addInstance("console", "dev1", "a", false));
  assert.ok(addInstance("com10", "dev1", "a", false));
});

test("lower-cases names on add and use and refuses names that differ only by case", () => {
  const file = addInstance("Dev", "dev1", "a", false);
  assert.equal(path.basename(file), "dev.env");
  assert.throws(() => addInstance("dev", "dev1", "a", false), /Instance "dev" already exists/);
  assert.throws(() => addInstance("DEV", "dev1", "a", false), /Instance "dev" already exists/);
  setDefaultInstance("DEV");
  assert.equal(resolveInstanceName(undefined), "dev");
  // A profile created by hand (or before names were lower-cased) keeps its case.
  writeFileSync(path.join(process.env.AI4SNOW_HOME, "instances", "Prod.env"), "SN_INSTANCE=prod1\nSN_USER=a\nSN_PASSWORD=pw\n");
  assert.throws(() => addInstance("prod", "prod1", "a", false), /differs only by case from the existing "Prod"/);
  assert.equal(loadInstance("Prod").name, "Prod");
});

test("validates the instance name from -i, AI4SNOW_INSTANCE and the default file", () => {
  assert.throws(() => resolveInstanceName("../../etc"), /Invalid instance name/);
  assert.throws(() => resolveInstanceName(undefined, { ...process.env, AI4SNOW_INSTANCE: "../x" }), /Invalid instance name/);
  assert.throws(() => resolveInstanceName(undefined, { ...process.env, AI4SNOW_INSTANCE: "nul" }), /Invalid instance name/);
  writeFileSync(path.join(process.env.AI4SNOW_HOME, "default"), "..\\..\\etc\n");
  assert.throws(() => resolveInstanceName(undefined), /Invalid instance name/);
});

test("SN_PROTECTED is fail-closed: true/false only, inline comments stripped, missing means protected", () => {
  assert.equal(parseProtected("true # prod", "f"), true);
  assert.equal(parseProtected("FALSE", "f"), false);
  assert.equal(parseProtected(undefined, "f"), true);
  for (const bad of ["on", "yes", "1", "", "# just a comment", "truthy"]) assert.throws(() => parseProtected(bad, "f"), ConfigError, bad);
});

test("SN_WRITES is fail-closed: story-only only, inline comments stripped, missing means no value (B-966)", () => {
  for (const good of ["story-only", " Story-Only ", "story-only # the story PDI"]) assert.equal(parseWrites(good, "f"), "story-only", good);
  assert.equal(parseWrites(undefined, "f"), undefined);
  for (const bad of ["maybe", "", "any", "none", "story_only", "story-only,", "# story-only", "true"])
    assert.throws(
      () => parseWrites(bad, "/p/dev.env"),
      (error) => error instanceof ConfigError && error.message.startsWith("/p/dev.env: SN_WRITES must be story-only"),
      bad,
    );
  const file = addInstance("pdi", "dev1", "admin", false);
  const body = `${readFileSync(file, "utf8").replace(/^SN_PASSWORD=.*$/m, "")}\nSN_PASSWORD=secret\n`;
  writeFileSync(file, body);
  assert.equal(loadInstance("pdi").writes, undefined);
  assert.equal(loadProfileFlags("pdi").writes, undefined);
  writeFileSync(file, `${body}SN_WRITES=story-only\n`);
  assert.equal(loadInstance("pdi").writes, "story-only");
  assert.equal(loadProfileFlags("pdi").writes, "story-only");
  for (const lines of ["SN_WRITES=\n", "SN_WRITES=maybe\n", "SN_WRITES=story-only\nSN_WRITES=story-only\n"]) {
    writeFileSync(file, `${body}${lines}`);
    assert.throws(() => loadInstance("pdi"), ConfigError, lines);
    assert.throws(() => loadProfileFlags("pdi"), ConfigError, lines);
    assert.match(describeInstances()[0].problem, /SN_WRITES/, lines);
  }
});

test("SN_PERF_ALLOW is fail-closed: table:field pairs only, any letter case, inline comments stripped, missing means no value (B-273)", () => {
  assert.equal(parsePerfAllow(undefined, "f"), undefined);
  for (const [raw, pairs] of [
    ["incident:u_ref", ["incident:u_ref"]],
    [" Incident:U_Ref , task:u_b,incident:u_ref # indexed by us", ["incident:u_ref", "task:u_b"]],
  ]) {
    assert.deepEqual(parsePerfAllow(raw, "f"), pairs, raw);
  }
  for (const bad of [
    "",
    "incident",
    "incident:",
    ":u_ref",
    "incident:u_ref,",
    "incident:a:b",
    "incident.u_ref",
    "incident:*",
    "incident:u ref",
    "# incident:u_ref",
  ])
    assert.throws(
      () => parsePerfAllow(bad, "/p/dev.env"),
      (error) => error instanceof ConfigError && error.message.startsWith("/p/dev.env: SN_PERF_ALLOW must be table:field pairs"),
      bad,
    );
  const file = addInstance("idx", "dev1", "admin", false);
  const body = `${readFileSync(file, "utf8").replace(/^SN_PASSWORD=.*$/m, "")}\nSN_PASSWORD=secret\n`;
  writeFileSync(file, body);
  for (const load of [loadInstance, loadProfileFlags]) assert.equal(load("idx").perfAllow, undefined);
  writeFileSync(file, `${body}SN_PERF_ALLOW=incident:u_ref\n`);
  for (const load of [loadInstance, loadProfileFlags]) assert.deepEqual(load("idx").perfAllow, ["incident:u_ref"]);
  for (const lines of ["SN_PERF_ALLOW=\n", "SN_PERF_ALLOW=incident\n", "SN_PERF_ALLOW=incident:a\nSN_PERF_ALLOW=incident:b\n"]) {
    writeFileSync(file, `${body}${lines}`);
    for (const load of [loadInstance, loadProfileFlags]) assert.throws(() => load("idx"), ConfigError, lines);
    assert.match(describeInstances()[0].problem, /SN_PERF_ALLOW/, lines);
  }
});

test("loadInstance rejects SN_PROTECTED=on/yes and duplicate keys; instances reports the problem", () => {
  const file = addInstance("prod", "prod1", "admin", true);
  for (const body of ["SN_PROTECTED=on\n", "SN_PROTECTED=yes\n", "SN_PROTECTED=false\nSN_PROTECTED=true\n", "SN_PASSWORD=x\nSN_PROTECTED=false\n"]) {
    writeFileSync(file, `SN_INSTANCE=prod1\nSN_USER=admin\nSN_PASSWORD=secret\n${body}`);
    assert.throws(() => loadInstance("prod"), ConfigError, body);
    const [row] = describeInstances();
    assert.equal(row.protected, true, "a broken file counts as protected");
    assert.equal(row.ready, false);
    assert.match(row.problem, /SN_PROTECTED|defined more than once/);
  }
  writeFileSync(file, "SN_INSTANCE=prod1\nSN_USER=admin\nSN_PASSWORD=secret\nSN_PROTECTED=true # production\n");
  assert.equal(loadInstance("prod").protected, true);
  assert.equal(describeInstances()[0].protected, true);
});
