import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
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

/** `whoami /groups /fo csv /nh` with these names for Everyone, Users and Authenticated Users. */
const groupList = (everyone, users, authenticated, administrators) =>
  [
    [everyone, "Well-known group", "S-1-1-0"],
    [administrators, "Alias", "S-1-5-32-544"],
    [users, "Alias", "S-1-5-32-545"],
    [authenticated, "Well-known group", "S-1-5-11"],
    ["ACME\\Domain Users", "Group", "S-1-5-21-1-2-3-513"],
    ["ACME\\Integrations", "Group", "S-1-5-21-1-2-3-1105"],
  ]
    .map(([name, type, sid]) => `"${name}","${type}","${sid}","Mandatory group, Enabled by default, Enabled group"\r\n`)
    .join("");
const ENGLISH = groupList("Everyone", "BUILTIN\\Users", "NT AUTHORITY\\Authenticated Users", "BUILTIN\\Administrators");
// As icacls and whoami print the console's code page, one character per byte: \x8e is Ä in 850, \x82 is é.
const GERMAN = groupList("Jeder", "VORDEFINIERT\\Benutzer", "NT-AUTORIT\x8eT\\Authentifizierte Benutzer", "VORDEFINIERT\\Administratoren");
const FRENCH = groupList("Tout le monde", "BUILTIN\\Utilisateurs", "AUTORITE NT\\Utilisateurs authentifi\x82s", "BUILTIN\\Administrateurs");

/** icacls' output for `printed`: the entries under each other, then its summary line. */
const icacls = (printed, entries, summary = "Successfully processed 1 files; Failed processing 0 files") =>
  `${printed} ${entries.join(`\r\n${" ".repeat(printed.length + 1)}`)}\r\n\r\n${summary}\r\n`;

/** A profile "dev" in a folder whose path holds spaces; `warnings(groups, entries)` judges it with captured output. */
function windowsProfile() {
  const home = path.join(tempDir("ai4snow-acl-"), "Everyone at Acme Corp");
  mkdirSync(path.join(home, "instances"), { recursive: true });
  writeFileSync(path.join(home, "instances", "dev.env"), "x");
  const env = { AI4SNOW_HOME: home };
  const judge = (groups, acl) => permissionWarnings(["dev"], env, "win32", { acl, groups: typeof groups === "string" ? () => groups : groups });
  return { home, judge, warnings: (groups, entries) => judge(groups, (file) => icacls(file, entries)) };
}
const OPEN = (label) =>
  `${label} can be read by other users of this machine (its ACL grants a group such as Everyone or Users access); restrict it to your account`;
const EXPOSED = [OPEN("the instances folder"), OPEN("dev.env")];
const UNCHECKED = ["the ACL of the instances folder could not be checked", "the ACL of dev.env could not be checked"];

test("Windows: an ACL that grants a broad group anything gives a warning, in any language and on a path with spaces (FIX-016)", () => {
  const { home, warnings } = windowsProfile();
  for (const [groups, entries, expected] of [
    // The user, SYSTEM and Administrators only.
    [ENGLISH, ["NT AUTHORITY\\SYSTEM:(I)(F)", "BUILTIN\\Administrators:(I)(F)", "DESKTOP\\ann:(I)(F)"], []],
    [GERMAN, ["NT-AUTORIT\x8eT\\SYSTEM:(I)(F)", "VORDEFINIERT\\Administratoren:(I)(F)", "DESKTOP\\jörg:(I)(F)"], []],
    [FRENCH, ["AUTORITE NT\\Syst\x8ame:(I)(F)", "BUILTIN\\Administrateurs:(I)(F)", "DESKTOP\\ann:(I)(F)"], []],
    // The first entry stands behind the path; the others on lines of their own.
    [ENGLISH, ["Everyone:(R)", "DESKTOP\\ann:(F)"], EXPOSED],
    [ENGLISH, ["DESKTOP\\ann:(F)", "BUILTIN\\Users:(I)(OI)(CI)(RX)"], EXPOSED],
    [ENGLISH, ["DESKTOP\\ann:(F)", "NT AUTHORITY\\Authenticated Users:(I)(M)"], EXPOSED],
    [ENGLISH, ["ACME\\Domain Users:(R)"], EXPOSED],
    [GERMAN, ["Jeder:(R)", "DESKTOP\\ann:(F)"], EXPOSED],
    [GERMAN, ["DESKTOP\\ann:(F)", "VORDEFINIERT\\Benutzer:(I)(RX)"], EXPOSED],
    [GERMAN, ["NT-AUTORIT\x8eT\\Authentifizierte Benutzer:(I)(M)"], EXPOSED],
    [FRENCH, ["DESKTOP\\ann:(F)", "AUTORITE NT\\Utilisateurs authentifi\x82s:(I)(M)"], EXPOSED],
    // A name Windows could not resolve is its SID.
    [ENGLISH, ["S-1-1-0:(R)"], EXPOSED],
    // Only denied, and a group that is not broad.
    [ENGLISH, ["Everyone:(DENY)(W)", "BUILTIN\\Users:(N)", "ACME\\Integrations:(R)", "DESKTOP\\ann:(F)"], []],
  ]) {
    const found = warnings(groups, entries);
    assert.deepEqual(found, expected, entries.join(" "));
    assert.ok(!found.join(" ").includes(home), "no filesystem path");
  }
});

test("Windows: an ACL or a group list that cannot be read is said, never taken for private (FIX-016)", () => {
  const { judge, warnings } = windowsProfile();
  const fails = () => {
    throw new Error("missing");
  };
  const own = ["DESKTOP\\ann:(F)"];
  assert.deepEqual(judge(ENGLISH, fails), UNCHECKED);
  assert.deepEqual(warnings(fails, own), UNCHECKED);
  assert.deepEqual(warnings("", own), UNCHECKED);
  assert.deepEqual(warnings(ENGLISH.replace("S-1-5-32-545", "S-1-5-32-555"), own), UNCHECKED);
  // No entry (no DACL: everyone has full access), and output that does not start with the file's name.
  assert.deepEqual(
    judge(ENGLISH, (file) => `${file} No permissions are set. All users have full control.\r\n`),
    UNCHECKED,
  );
  assert.deepEqual(
    judge(ENGLISH, () => icacls("C:\\other", ["Everyone:(R)"])),
    UNCHECKED,
  );
  // The two tools wrote different code pages: the name may be a broad group's.
  assert.deepEqual(warnings(FRENCH, ["AUTORITE NT\\Utilisateurs authentifi\xe9s:(I)(M)"]), UNCHECKED);
});

test(
  "Windows: the real icacls and whoami tell an open profile from a private one (FIX-016)",
  { skip: process.platform === "win32" ? false : "Windows only" },
  () => {
    const { home } = windowsProfile();
    const dir = path.join(home, "instances");
    const file = path.join(dir, "dev.env");
    const acl = (target, ...args) => execFileSync("icacls", [target, ...args], { stdio: "pipe" });
    const judged = () => permissionWarnings(["dev"], { AI4SNOW_HOME: home }, "win32");
    for (const target of [dir, file]) acl(target, "/inheritance:r", "/grant:r", `${userInfo().username}:F`);
    assert.deepEqual(judged(), []);
    for (const sid of ["S-1-1-0", "S-1-5-11", "S-1-5-32-545"]) {
      acl(file, "/grant", `*${sid}:(R)`);
      assert.deepEqual(judged(), [OPEN("dev.env")], sid);
      acl(file, "/remove:g", `*${sid}`);
    }
    assert.deepEqual(judged(), []);
  },
);
