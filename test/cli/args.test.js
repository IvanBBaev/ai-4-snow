import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch } from "../support/fake-fetch.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const VERSION = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version;

test("--version and -v print the package version and exit 0", async () => {
  for (const flag of ["--version", "-v"]) {
    const { exit, stdout } = await runCli([flag]);
    assert.equal(exit, 0);
    assert.equal(stdout, `${VERSION}\n`);
  }
  const spawned = spawnSync(process.execPath, [path.join(root, "build", "bin.js"), "--version"], { encoding: "utf8" });
  assert.equal(spawned.stdout, `${VERSION}\n`);
});

test("each command accepts only its own options and positionals", async () => {
  const env = testEnv();
  writeInstance(env, "dev");
  const cases = [
    ["instances", "--rollback"],
    ["run", "q.js", "-i", "dev", "--protected"],
    ["run", "a.js", "b.js", "-i", "dev"],
    ["instances", "extra"],
    ["probe", "dev"],
    ["guide", "--host", "x"],
    ["use", "dev", "prod"],
    ["kb", "table", "incident", "extra"],
    ["-i", "dev", "run", "q.js"],
  ];
  for (const argv of cases) {
    const instance = fakeFetch({});
    const { exit, json } = await runCli(argv, { env, fetchImpl: instance.fetchImpl });
    assert.equal(exit, 64, argv.join(" "));
    assert.equal(json.failure, "usage", argv.join(" "));
    assert.deepEqual(instance.calls, [], argv.join(" "));
  }
});

test("<command> --help lists only that command's options", async () => {
  const run = await runCli(["run", "--help"]);
  assert.equal(run.exit, 0);
  assert.match(run.stdout, /^Usage: ai-4-snow run \[file\|-\] \[options\]\n/);
  assert.match(run.stdout, /--timeout <seconds>/);
  assert.doesNotMatch(run.stdout, /--host/);
  assert.doesNotMatch(run.stdout, /--no-discover/, "deprecated options are not listed");
  const add = await runCli(["add", "--help"]);
  assert.match(add.stdout, /--host <host>/);
  assert.doesNotMatch(add.stdout, /--timeout/);
});

test("FIX-297: the --reason help of every command names discover --all-domains among the uses that need one", async () => {
  for (const command of ["run", "discover", "probe"]) {
    const { stdout } = await runCli([command, "--help"]);
    const line = stdout.split("\n").find((text) => text.trim().startsWith("--reason <text>"));
    assert.match(line, /required with --write, with discover --all-domains and on protected instances/, command);
  }
});

test("FIX-213: the --reason and --ticket help of every command that takes them says they never hold a secret, and a ticket is its number", async () => {
  for (const command of ["check", "run", "probe", "discover", "doctor"]) {
    const { exit, stdout } = await runCli([command, "--help"]);
    assert.equal(exit, 0, command);
    const line = (flag) => stdout.split("\n").find((text) => text.startsWith(`  ${flag} `)) ?? "";
    assert.match(line("--reason <text>"), /; never a secret, a token or a password$/, command);
    assert.match(line("--ticket <id>"), /; its number only, never a secret, a token or a password$/, command);
  }
});

test("guide starts with the version marker", async () => {
  const { stdout } = await runCli(["guide"]);
  assert.equal(stdout.split("\n")[0], `<!-- ai-4-snow v${VERSION} -->`);
});

test("global output flags may come before the command", async () => {
  const env = testEnv();
  writeInstance(env, "dev");
  const { exit, stdout } = await runCli(["--pretty", "instances"], { env });
  assert.equal(exit, 0);
  assert.match(stdout, /^\{\n {2}"v": 1/);
});
