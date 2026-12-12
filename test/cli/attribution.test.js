import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { readHistory } from "../../build/history.js";
import { attributionTrailer, sanitiseReason } from "../../build/protocol.js";
import { dataDir, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";

const { version } = JSON.parse(readFileSync(fileURLToPath(new URL("../../package.json", import.meta.url)), "utf8"));
const VERSION = /^ai-4-snow\/\d+\.\d+\.\d+\S* \(node\/\d+\.\d+\.\d+; [a-z0-9]+\)$/;

function setup(options = {}) {
  const env = testEnv();
  writeInstance(env, "dev", options);
  const script = path.join(tempDir("ai4snow-attr-"), "q.js");
  writeFileSync(script, "var n = 1;\nreturn n;");
  return { env, script };
}

test("the posted script ends with the attribution trailer and keeps line 1", async () => {
  const { env, script } = setup();
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const { exit } = await runCli(["run", script, "-i", "dev", "--reason", "count for INC1\n*/ evil", "--ticket", "CHG0001"], {
    env,
    fetchImpl: instance.fetchImpl,
  });
  assert.equal(exit, 0);
  const posted = instance.calls.find((c) => c.key === "POST sys.scripts.do").body.get("script");
  const lines = posted.split("\n");
  assert.ok(lines[0].endsWith("var n = 1;"), "the user's line 1 is still on line 1");
  const [{ started }] = readHistory("dev", dataDir(env));
  const trailer = lines.find((line) => line.startsWith("// ai-4-snow "));
  assert.equal(trailer, `// ai-4-snow ${version} run ${started.id} reason: count for INC1 * / evil ticket: CHG0001`);
  assert.equal(lines.indexOf(trailer), lines.indexOf("return n;") + 1);
  assert.equal(started.reason, "count for INC1 * / evil");
  assert.equal(started.ticket, "CHG0001");
  for (const call of instance.calls) assert.match(call.userAgent, VERSION, call.key);
});

test("--raw gets the trailer as its only addition", async () => {
  const { env, script } = setup();
  const instance = fakeFetch(
    scriptsBackground({ body: "<HTML><BODY>[0:00:00.001] Script completed in scope global: script<HR/><PRE>*** Script: 1<BR/></PRE><HR/></BODY></HTML>" }),
  );
  writeFileSync(script, "var n = 1;\ngs.print(n);");
  await runCli(["run", script, "-i", "dev", "--raw"], { env, fetchImpl: instance.fetchImpl });
  const posted = instance.calls.find((c) => c.key === "POST sys.scripts.do").body.get("script");
  assert.match(posted, /^var n = 1;\ngs\.print\(n\);\n\/\/ ai-4-snow \S+ run \S+$/);
});

test("the trailer is one line without a comment terminator, user name or host", () => {
  assert.equal(sanitiseReason("a\r\nb\u2028c */ d\u0007"), "a b c * / d");
  assert.equal(sanitiseReason("x".repeat(500)).length, 120);
  const trailer = attributionTrailer("1.2.3", "r1", "why\n*/ now");
  assert.equal(trailer, "// ai-4-snow 1.2.3 run r1 reason: why * / now");
  assert.equal(attributionTrailer("1.2.3", "r1"), "// ai-4-snow 1.2.3 run r1");
});

test("a protected confirmation without --reason exits 64 with zero requests", async () => {
  for (const argv of [["run", "SCRIPT"], ["discover"], ["probe"]]) {
    const { env, script } = setup({ protected: true });
    const instance = fakeFetch({});
    const { exit, json, stdout, stderr } = await runCli([...argv.map((a) => (a === "SCRIPT" ? script : a)), "-i", "dev", "--allow-protected"], {
      env,
      fetchImpl: instance.fetchImpl,
    });
    assert.equal(exit, 64, argv[0]);
    assert.match(json.message, /--reason/);
    assert.deepEqual(instance.calls, []);
    assert.ok(!`${stdout}${stderr}`.includes("allow-protected"));
  }
});
