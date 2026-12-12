import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { permissionWarnings } from "../build/config.js";
import { resolvePaths } from "../build/paths.js";
import { tempDir } from "./support/tmp.mjs";

const HOME = { linux: "/home/ann", darwin: "/Users/ann", win32: "C:\\Users\\ann" };

// [platform, env, configDir, dataDir, legacyDir]
const TABLE = [
  ["linux", {}, "/home/ann/.config/ai-4-snow", "/home/ann/.local/share/ai-4-snow", "/home/ann/.config/ai-4-snow"],
  ["linux", { XDG_CONFIG_HOME: "/x/cfg", XDG_DATA_HOME: "/x/data" }, "/x/cfg/ai-4-snow", "/x/data/ai-4-snow", "/home/ann/.config/ai-4-snow"],
  ["darwin", {}, "/Users/ann/.config/ai-4-snow", "/Users/ann/.local/share/ai-4-snow", "/Users/ann/.config/ai-4-snow"],
  ["darwin", { AI4SNOW_HOME: "/tmp/a4s" }, "/tmp/a4s", "/tmp/a4s/data", "/tmp/a4s"],
  ["linux", { AI4SNOW_HOME: "/tmp/a4s", AI4SNOW_DATA: "/big/data" }, "/tmp/a4s", "/big/data", "/tmp/a4s"],
  ["darwin", { AI4SNOW_CONFIG: "/c", AI4SNOW_DATA: "/d", AI4SNOW_HOME: "/ignored" }, "/c", "/d", "/ignored"],
  [
    "win32",
    { LOCALAPPDATA: "C:\\Users\\ann\\AppData\\Local" },
    "C:\\Users\\ann\\AppData\\Local\\ai-4-snow\\config",
    "C:\\Users\\ann\\AppData\\Local\\ai-4-snow\\data",
    "C:\\Users\\ann\\.config\\ai-4-snow",
  ],
  ["win32", {}, "C:\\Users\\ann\\AppData\\Local\\ai-4-snow\\config", "C:\\Users\\ann\\AppData\\Local\\ai-4-snow\\data", "C:\\Users\\ann\\.config\\ai-4-snow"],
  ["win32", { AI4SNOW_HOME: "D:\\a4s", APPDATA: "C:\\Roaming" }, "D:\\a4s", "D:\\a4s\\data", "D:\\a4s"],
  ["win32", { AI4SNOW_CONFIG: "E:\\c" }, "E:\\c", "C:\\Users\\ann\\AppData\\Local\\ai-4-snow\\data", "C:\\Users\\ann\\.config\\ai-4-snow"],
];

for (const [platform, env, configDir, dataDir, legacyDir] of TABLE) {
  test(`paths on ${platform} with ${JSON.stringify(env)}`, () => {
    assert.deepEqual(resolvePaths({ env, platform, homedir: HOME[platform] }), { configDir, dataDir, legacyDir });
  });
}

test("the knowledge root never shares a parent with instances/", () => {
  for (const [platform, env] of TABLE) {
    const { configDir, dataDir } = resolvePaths({ env, platform, homedir: HOME[platform] });
    assert.notEqual(configDir, dataDir, `${platform} ${JSON.stringify(env)}`);
  }
});

test("POSIX: a 0644 .env or a 0755 instances folder gives a warning without a path", { skip: process.platform === "win32" ? "POSIX modes" : false }, () => {
  const home = tempDir("ai4snow-perm-");
  const dir = path.join(home, "instances");
  mkdirSync(dir, { mode: 0o700 });
  chmodSync(dir, 0o700);
  const file = path.join(dir, "dev.env");
  writeFileSync(file, "SN_INSTANCE=dev1\n", { mode: 0o600 });
  chmodSync(file, 0o600);
  const env = { AI4SNOW_HOME: home };
  assert.deepEqual(permissionWarnings(["dev"], env, "darwin"), []);
  chmodSync(file, 0o644);
  chmodSync(dir, 0o755);
  const warnings = permissionWarnings(["dev"], env, "darwin");
  assert.deepEqual(warnings, [
    "the instances folder is accessible by other users (mode 755); chmod 700 it",
    "dev.env is readable by other users (mode 644); chmod 600 it",
  ]);
  assert.ok(!warnings.join(" ").includes(home), "no filesystem path");
});

test("Windows: an ACL granting Users or Everyone gives a warning; a failed icacls only warns", () => {
  const home = tempDir("ai4snow-acl-");
  mkdirSync(path.join(home, "instances"));
  writeFileSync(path.join(home, "instances", "dev.env"), "x");
  const env = { AI4SNOW_HOME: home };
  const own = (file) => `${file} DESKTOP\\ann:(F)\n         NT AUTHORITY\\SYSTEM:(F)\n`;
  assert.deepEqual(permissionWarnings(["dev"], env, "win32", own), []);
  const open = (file) => `${file} BUILTIN\\Users:(RX)\n         DESKTOP\\ann:(F)\n`;
  assert.equal(permissionWarnings(["dev"], env, "win32", open).length, 2);
  const broken = () => {
    throw new Error("icacls missing");
  };
  assert.deepEqual(permissionWarnings(["dev"], env, "win32", broken), [
    "the ACL of the instances folder could not be checked",
    "the ACL of dev.env could not be checked",
  ]);
});
