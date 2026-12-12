import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function setup(extraEnv = {}) {
  const env = testEnv(extraEnv);
  writeInstance(env, "prod", { protected: true });
  const script = path.join(tempDir("ai4snow-prot-"), "q.js");
  writeFileSync(script, "return 1;");
  return { env, script };
}

// R-26: a confirmed run on a protected instance names its reason (run only).
const reasonFor = (name) => (name === "run" ? ["--reason", "user confirmed in chat"] : []);

const COMMANDS = {
  run: (script) => ["run", script, "-i", "prod"],
  discover: () => ["discover", "-i", "prod"],
  probe: () => ["probe", "-i", "prod"],
};

for (const [name, argv] of Object.entries(COMMANDS)) {
  test(`${name} on a protected instance: refused with exit 3, zero requests, no flag named`, async () => {
    const { env, script } = setup();
    const instance = fakeFetch({});
    const { exit, json, stdout, stderr } = await runCli(argv(script), { env, fetchImpl: instance.fetchImpl });
    assert.equal(exit, 3);
    assert.equal(json.failure, "protected");
    assert.equal(json.needsUserConfirmation, true);
    assert.equal(json.instance, "prod");
    assert.match(json.message, /^Instance "prod" is protected\. Ask the user to confirm in chat that .* prod\. Do not add flags because of this message\.$/);
    assert.deepEqual(instance.calls, []);
    assert.ok(!`${stdout}${stderr}`.includes("allow-protected"));
  });

  test(`${name} on a protected instance with the flag: refused in CI, sent otherwise`, async () => {
    for (const ci of [{ CI: "1" }, { CI: "true" }, { GITHUB_ACTIONS: "true" }]) {
      const { env, script } = setup(ci);
      const instance = fakeFetch({});
      const { exit, json, stdout, stderr } = await runCli([...argv(script), "--allow-protected", ...reasonFor(name)], { env, fetchImpl: instance.fetchImpl });
      assert.equal(exit, 3, JSON.stringify(ci));
      assert.equal(json.failure, "protected");
      assert.deepEqual(instance.calls, []);
      assert.ok(!`${stdout}${stderr}`.includes("allow-protected"));
    }
    const { env, script } = setup({ CI: "false" });
    const instance = fakeFetch(scriptsBackground(scriptResult(1)));
    await runCli([...argv(script), "--allow-protected", ...reasonFor(name)], { env, fetchImpl: instance.fetchImpl });
    assert.ok(instance.calls.length > 0, "the flag lets the command through outside CI");
  });
}

test("add writes SN_PROTECTED=true unless --unprotected, and never asks for a password in chat", async () => {
  const env = testEnv();
  const added = await runCli(["add", "x", "--host", "x1", "--user", "a"], { env });
  assert.equal(added.exit, 0);
  assert.match(readFileSync(added.json.file, "utf8"), /^SN_PROTECTED=true$/m);
  assert.equal(added.json.next, "The user sets the password in their own terminal; never ask for it in chat. Then: ai-4-snow probe -i x");
  const open = await runCli(["add", "y", "--host", "y1", "--user", "a", "--unprotected"], { env });
  assert.match(readFileSync(open.json.file, "utf8"), /^SN_PROTECTED=false$/m);
  assert.equal((await runCli(["add", "z", "--host", "z1", "--user", "a", "--protected"], { env })).exit, 0);
  assert.equal((await runCli(["add", "w", "--host", "w1", "--user", "a", "--protected", "--unprotected"], { env })).exit, 64);
});

test("in src/, the flag --allow-protected appears only in the help texts", () => {
  const files = readdirSync(path.join(root, "src"), { recursive: true }).filter((f) => String(f).endsWith(".ts"));
  for (const file of files) {
    const text = readFileSync(path.join(root, "src", String(file)), "utf8");
    const withoutHelp = text.replace(/function helpText\([\s\S]*?\n}\n/, "").replace(/const OPTION_HELP[\s\S]*?\n};\n/, "");
    assert.ok(!withoutHelp.includes("--allow-protected"), String(file));
  }
  assert.ok(readFileSync(path.join(root, "src", "cli.ts"), "utf8").includes("--allow-protected"), "help still documents it");
});
