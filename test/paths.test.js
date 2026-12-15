import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import { icaclsSave } from "../build/acl.js";
import { permissionWarnings } from "../build/config.js";
import { permissionsCheck } from "../build/doctor.js";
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

/** What `icacls <name> /save` writes for a list in SDDL: the name, then the list. */
const saved = (list) => `dev.env\r\nD:${list}\r\n`;
/** The list every profile has under %LOCALAPPDATA%: SYSTEM, Administrators and the user, inherited. */
const PRIVATE = "(A;ID;FA;;;SY)(A;ID;FA;;;BA)(A;ID;FA;;;S-1-5-21-1-2-3-1001)";

/** A profile "dev" in a folder whose path holds spaces and letters outside ASCII; `judge(readAcl)` gives the warnings about it. */
function windowsProfile() {
  const home = path.join(tempDir("ai4snow-acl-"), "Everyone at Jörg & Аня");
  mkdirSync(path.join(home, "instances"), { recursive: true });
  writeFileSync(path.join(home, "instances", "dev.env"), "x");
  return { home, judge: (readAcl) => permissionWarnings(["dev"], { AI4SNOW_HOME: home }, "win32", readAcl) };
}
const OPEN = (label) =>
  `${label} can be read by other users of this machine (its ACL grants a group such as Everyone or Users access); restrict it to your account`;

test("Windows: an ACL that grants a broad group anything gives a warning, by SID or alias, whatever the language of Windows (FIX-016)", () => {
  const { home, judge } = windowsProfile();
  const domain = "S-1-5-21-11-22-33";
  // Everyone ("Jeder") and Users ("VORDEFINIERT\\Benutzer") first, then each other group, as SDDL names it.
  const broad = ["WD", "BU", "AU", "IU", "NU", "AN", "BG", "RU", "DU", "DG", "S-1-1-0", "S-1-2-0", "S-1-2-1", "S-1-5-2", "S-1-5-4", "S-1-5-7"];
  broad.push("S-1-5-11", "S-1-5-14", "S-1-5-15", "S-1-5-113", "S-1-18-1", "S-1-5-32-545", "S-1-5-32-546", "S-1-5-32-554", `${domain}-513`, `${domain}-514`);
  for (const account of broad) {
    for (const list of [`(A;;FR;;;${account})${PRIVATE}`, `PAI${PRIVATE}(A;OICIID;0x1200a9;;;${account})`]) {
      const found = judge(() => saved(list));
      assert.deepEqual(found, [OPEN("the instances folder"), OPEN("dev.env")], list);
      assert.ok(!found.join(" ").includes(home), "no filesystem path");
    }
  }
  // A conditional entry, and no list at all: everyone has full access.
  assert.equal(judge(() => saved(`(XA;;FR;;;WD;(@User.Project == "x"))${PRIVATE}`)).length, 2);
  assert.equal(judge(() => saved("NO_ACCESS_CONTROL")).length, 2);
});

test("Windows: an ACL of the user, SYSTEM and Administrators is private; so is an entry that denies, and one for a narrower group (FIX-016)", () => {
  const { judge } = windowsProfile();
  for (const list of [
    PRIVATE,
    "PAI(A;;FA;;;S-1-5-21-1-2-3-1001)",
    `(D;;FW;;;WD)(OD;;FR;;;BU)(XD;;FR;;;AU;(@User.Project == "x"))${PRIVATE}`,
    // Another single account and a group of the domain: not looked for.
    `(A;;FR;;;S-1-5-21-1-2-3-1002)(A;;FR;;;S-1-5-21-11-22-33-1513)${PRIVATE}`,
  ])
    assert.deepEqual(
      judge(() => saved(list)),
      [],
      list,
    );
});

test("Windows: an ACL that cannot be read is said, never taken for private (FIX-016)", () => {
  const { judge } = windowsProfile();
  const unchecked = ["the ACL of the instances folder could not be checked", "the ACL of dev.env could not be checked"];
  const failing = () => {
    throw new Error("icacls missing");
  };
  for (const readAcl of [
    failing,
    () => "",
    () => "dev.env\r\n",
    () => saved(""),
    () => saved("PAI"),
    () => saved(`(A;FR;WD)${PRIVATE}`),
    () => saved(`${PRIVATE}(A;FR;WD)`),
    () => Buffer.from(saved(PRIVATE), "utf16le").toString("latin1"),
  ])
    assert.deepEqual(judge(readAcl), unchecked);
});

test("Windows: icacls runs by its full path and prints nothing (FIX-016)", () => {
  const { command, args, options } = icaclsSave("C:\\p q\\dev.env", "C:\\t\\acl", "D:\\Windows");
  assert.equal(command, "D:\\Windows\\System32\\icacls.exe");
  assert.deepEqual(args, ["C:\\p q\\dev.env", "/save", "C:\\t\\acl", "/q"]);
  assert.equal(options.stdio, "ignore");
  assert.match(icaclsSave("x", "y").command, /\\System32\\icacls\.exe$/);
});

test(
  "Windows: the real icacls tells an open profile from a private one, and doctor's hint closes it (FIX-016)",
  { skip: process.platform === "win32" ? false : "Windows only" },
  () => {
    const { home, judge } = windowsProfile();
    const dir = path.join(home, "instances");
    const file = path.join(dir, "dev.env");
    const icacls = (target, ...args) => execFileSync("icacls", [target, ...args], { stdio: "pipe" });
    // The two commands of doctor's hint, as cmd.exe splits them.
    const { hint } = permissionsCheck({ AI4SNOW_HOME: home }, "win32", () => saved("(A;;FR;;;WD)"));
    const commands = [.../icacls "<instances folder>(.*?)" (\/.*?)(?: and then|;)/g[Symbol.matchAll](hint)].map(([, below, args]) => [
      `${dir}${below}`,
      ...args.split(" ").map((arg) => arg.replaceAll('"', "").replace("%USERNAME%", userInfo().username)),
    ]);
    assert.equal(commands.length, 2, hint);
    const close = () => {
      for (const command of commands) {
        icacls(...command);
        assert.equal(readFileSync(file, "utf8"), "x", "the user can still read the profile after each command");
      }
    };
    close();
    assert.deepEqual(judge(), []);
    for (const sid of ["S-1-1-0", "S-1-5-11", "S-1-5-32-545", "S-1-5-4", "S-1-5-32-546"]) {
      icacls(file, "/grant", `*${sid}:(R)`);
      assert.deepEqual(judge(), [OPEN("dev.env")], sid);
      icacls(file, "/remove:g", `*${sid}`);
      assert.deepEqual(judge(), [], sid);
    }
    for (const sid of ["S-1-1-0", "S-1-5-11", "S-1-5-32-545"]) icacls(file, "/grant", `*${sid}:(R)`);
    icacls(dir, "/grant", "*S-1-1-0:(OI)(CI)(R)");
    assert.deepEqual(judge(), [OPEN("the instances folder"), OPEN("dev.env")]);
    close();
    assert.deepEqual(judge(), []);
  },
);
