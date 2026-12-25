// The command registry and doctor's (B-123): what each command touches, which module a command loads, and doctor's order.
import assert from "node:assert/strict";
import { test } from "node:test";
import { COMMANDS } from "../../build/commands/index.js";
import { LOCAL_CHECKS } from "../../build/doctor/index.js";
import { runCli, testEnv, writeInstance } from "../support/cli.mjs";

/** The commands of which some form contacts an instance; `story`'s verbs will. */
const REQUESTS = ["story", "doctor", "probe", "discover", "run"];

test("the registry says of every command whether it contacts an instance and what local data it prints: kb, check, guide and instances make no requests", () => {
  const requests = Object.fromEntries(COMMANDS.map((command) => [command.name, command.requests]));
  for (const name of ["kb", "check", "guide", "instances"]) assert.equal(requests[name], false, name);
  assert.deepEqual(
    COMMANDS.filter((command) => command.requests).map(({ name }) => name),
    REQUESTS,
  );
  const reads = Object.fromEntries(COMMANDS.map((command) => [command.name, command.reads]));
  for (const { name } of COMMANDS) assert.ok(typeof requests[name] === "boolean" && reads[name].length > 0, name);
  assert.deepEqual(reads.kb, ["knowledge", "profiles"]);
  assert.deepEqual(reads.check, ["script", "knowledge", "profiles"]);
  assert.deepEqual(reads.guide, ["package"]);
  assert.deepEqual(reads.instances, ["profiles", "knowledge"]);
  assert.deepEqual(reads.history, ["history"]);
});

test("the registry says of every command what it may write; test/kb-offline.test.js proves each class (B-442)", () => {
  const classes = Object.fromEntries(COMMANDS.map((command) => [command.name, command.writeClass]));
  const named = { check: "none", doctor: "none", instances: "none", guide: "none", scratch: "ai4snow", kb: "cache" };
  for (const { name } of COMMANDS) assert.equal(classes[name], named[name] ?? "other", name);
});

test("a command loads its own module and no other, and a usage error, help or --version loads none; kb, check, guide and instances make no request", async () => {
  const loaded = [];
  const loads = COMMANDS.map((command) => [command, command.load]);
  for (const [command, load] of loads) {
    command.load = () => {
      loaded.push(command.name);
      return load();
    };
  }
  let requests = 0;
  const env = testEnv();
  writeInstance(env, "acme", { host: "dev.example.com", customDomain: true });
  const cli = async (argv, stdin) => {
    loaded.length = 0;
    const fetchImpl = async () => {
      requests++;
      throw new Error("a request");
    };
    const { exit } = await runCli(argv, { env, stdin, fetchImpl, validate: false });
    return { exit, loaded: [...loaded] };
  };
  try {
    assert.deepEqual(await cli(["guide"]), { exit: 0, loaded: ["guide"] });
    assert.deepEqual(await cli(["instances"]), { exit: 0, loaded: ["instances"] });
    assert.deepEqual(await cli(["check", "-"], "return 1;"), { exit: 0, loaded: ["check"] });
    assert.deepEqual((await cli(["kb", "status", "-i", "acme"])).loaded, ["kb"]);
    assert.equal(requests, 0);
    assert.deepEqual((await cli(["doctor"])).loaded, ["doctor"]);
    for (const argv of [["--help"], ["--version"], ["run", "--help"], ["help", "kb"]])
      assert.deepEqual(await cli(argv), { exit: 0, loaded: [] }, argv.join(" "));
    for (const argv of [["nosuch"], ["kb", "--no-such-flag"], ["use", "a", "b", "c"]])
      assert.deepEqual(await cli(argv), { exit: 64, loaded: [] }, argv.join(" "));
  } finally {
    for (const [command, load] of loads) command.load = load;
  }
});

test("doctor's registry fixes the order of its local checks", () => {
  assert.deepEqual(
    LOCAL_CHECKS.map(([check]) => check),
    ["node", "node-options", "folders", "layout", "permissions", "keys", "approval-key", "tls", "ca", "proxy", "transport", "shadowing", "skill", "default"],
  );
});

test("doctor prints its checks in the registry's order, each under its registry name", async () => {
  const { json } = await runCli(["doctor"], { env: testEnv() });
  const names = json.checks.map(({ check }) => check).filter((name, i, all) => name !== all[i - 1]);
  assert.deepEqual(
    names.slice(0, LOCAL_CHECKS.length),
    LOCAL_CHECKS.map(([check]) => check),
  );
});
