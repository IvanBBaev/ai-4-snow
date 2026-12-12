import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { statSync, writeFileSync } from "node:fs";
import { tempDir } from "./support/tmp.mjs";
import {
  addInstance,
  ConfigError,
  listInstanceNames,
  loadInstance,
  normalizeBaseUrl,
  parseEnvFile,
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
  assert.equal(normalizeBaseUrl("https://x.example.com/nav"), "https://x.example.com");
  assert.throws(() => normalizeBaseUrl("http://x.example.com"), ConfigError);
});

test("parses env files with quotes, comments and export", () => {
  assert.deepEqual(parseEnvFile('# c\nexport A=1\nB="two words"\nC=\'x=y\'\n'), { A: "1", B: "two words", C: "x=y" });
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
