// The help texts and doctor's output, byte for byte (B-123): the snapshots in snapshots/ were taken from src/cli.ts and
// src/doctor.ts before they were split. After a wanted change: UPDATE_GOLDEN=1 node --test test/cli/snapshots.test.js
// (npm run golden:update runs it too), and review the diff.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { packageVersion } from "../../build/version.js";
import { commandNames } from "../../build/cli.js";
import { runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "snapshots");
const root = path.resolve(dir, "..", "..", "..");
const NO_MODES = process.platform === "win32" || process.getuid?.() === 0 ? "needs POSIX modes and no root" : false;

/** What differs between machines, as a placeholder: the temp folders (as given and resolved), the package, the versions. */
function portable(text, folders) {
  const places = Object.entries({ ...folders, "<package>": root });
  const names = places.flatMap(([name, folder]) => [folder, realpathSync(folder)].map((at) => [at, name]));
  let out = text;
  for (const [at, name] of names.sort((a, b) => b[0].length - a[0].length)) out = out.replaceAll(JSON.stringify(at).slice(1, -1), name).replaceAll(at, name);
  out = out
    .replaceAll(`Node ${process.versions.node}`, "Node <node>")
    .replaceAll(packageVersion(), "<version>")
    .replaceAll(/ in \d+ ms/g, " in <n> ms")
    .replaceAll(/\b[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/g, "<id>");
  return process.platform === "win32" ? out.replaceAll(/(<[a-z0-9]+>)((?:\\{1,2}[\w.<>-]+)+)/g, (_, at, rest) => at + rest.replaceAll(/\\+/g, "/")) : out;
}

/** One part of a snapshot file: the command, its exit, its stdout and, when there is one, its stderr. */
const part = (argv, { exit, stdout, stderr }, folders) =>
  portable(`$ ai-4-snow ${argv.join(" ")}\nexit ${exit}\n${stdout}${stderr ? `--- stderr\n${stderr}` : ""}\n`, folders);

function matches(name, parts) {
  const file = path.join(dir, name);
  const text = parts.join("");
  if (process.env.UPDATE_GOLDEN === "1") writeFileSync(file, text);
  assert.equal(text, readFileSync(file, "utf8").replaceAll("\r\n", "\n"));
}

test("the help of the CLI and of every command is its snapshot", async () => {
  const env = testEnv();
  const names = [...new Set(commandNames().map((name) => name.split(" ")[0]))];
  assert.ok(names.length >= 16, names.join(", "));
  const subcommands = commandNames().filter((name) => name.includes(" "));
  const parts = [];
  for (const argv of [["--help"], [], ["help"], ...[...names, ...subcommands].map((name) => [...name.split(" "), "--help"])]) {
    const ran = await runCli(argv, { env, platform: "linux" });
    assert.equal(ran.exit, 0, argv.join(" "));
    parts.push(part(argv, ran, { "<home>": env.AI4SNOW_HOME }));
  }
  // `help <command>` is the same text: one snapshot serves both.
  for (const name of names) {
    const short = await runCli(["help", name], { env, platform: "linux" });
    assert.equal(short.stdout, (await runCli([name, "--help"], { env, platform: "linux" })).stdout, name);
  }
  matches("help.txt", parts);
});

function setup(extra = {}) {
  const [home, cwd] = [tempDir("ai4snow-home-"), tempDir("ai4snow-cwd-")];
  const env = testEnv({ HOME: home, USERPROFILE: home, ...extra });
  return { env, home, cwd, folders: { "<user>": home, "<cwd>": cwd, "<home>": env.AI4SNOW_HOME } };
}

async function doctor({ env, cwd, folders }, args = [], answers = {}, options = {}) {
  const instance = fakeFetch(answers);
  const argv = ["doctor", ...args];
  const ran = await runCli(argv, { env, cwd: () => cwd, platform: "linux", fetchImpl: instance.fetchImpl, ...options });
  return `${part(argv, ran, folders)}${instance.calls.length} request(s)\n\n`;
}

test("doctor's output is its snapshot", { skip: NO_MODES }, async () => {
  const parts = [await doctor(setup(), ["--pretty"])];

  const clean = setup();
  writeInstance(clean.env, "dev", { dataClass: "none" });
  const answers = scriptsBackground(scriptResult(1));
  for (const args of [["--pretty"], ["-i", "dev"], ["-i", "dev", "--offline"], ["-i", "none"]]) parts.push(await doctor(clean, args));
  parts.push(await doctor(clean, ["-i", "dev", "--online", "--pretty"], answers));
  for (const args of [["--online"], ["--online", "--offline"], ["-i", "../dev"], ["dev"]]) parts.push(await doctor(clean, args));

  // Every check that a setting or a file can fail, failing at once: their order, words and hints.
  const broken = setup({
    NODE_TLS_REJECT_UNAUTHORIZED: "0",
    NODE_EXTRA_CA_CERTS: "missing.pem",
    NODE_OPTIONS: "--require ./hook.js",
    NODE_USE_ENV_PROXY: "1",
    HTTPS_PROXY: "socks5://proxy.example:1080",
  });
  const open = writeInstance(broken.env, "big", { protected: true, dataClass: "none" });
  chmodSync(open, 0o644);
  writeInstance(broken.env, "plain", { password: "" });
  writeFileSync(path.join(broken.env.AI4SNOW_HOME, "default"), "gone\n");
  const shadow = path.join(broken.cwd, "ai-4-snow");
  writeFileSync(shadow, "#!/bin/sh\n");
  chmodSync(shadow, 0o755);
  broken.env.PATH = ".";
  // The old layout is under the default folders, which AI4SNOW_HOME replaces: a file of it where the instance folder is.
  writeFileSync(path.join(broken.env.AI4SNOW_HOME, "history"), "");
  const skill = path.join(broken.home, ".claude", "skills", "ai-4-snow");
  mkdirSync(skill, { recursive: true });
  writeFileSync(path.join(skill, "SKILL.md"), "---\nname: ai-4-snow\n---\n");
  for (const args of [["--pretty"], ["-i", "plain", "--online"], ["-i", "big", "--online"]])
    parts.push(await doctor(broken, args, answers, { execArgv: ["--tls-keylog=keys.log"] }));
  matches("doctor.txt", parts);
});
