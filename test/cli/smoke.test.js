import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runCli, testEnv, writeInstance, dataDir } from "../support/cli.mjs";
import { fakeFetch, scriptError, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function scriptFile(body) {
  const file = path.join(tempDir("ai4snow-script-"), "query.js");
  writeFileSync(file, body);
  return file;
}

test("run goes through main: login, form, post, logout; result and history", async () => {
  const env = testEnv();
  writeInstance(env, "dev");
  const instance = fakeFetch(scriptsBackground(scriptResult({ n: 3 }, ["hi"])));
  const { exit, json, stderr } = await runCli(["run", scriptFile("return {n: 3};"), "-i", "dev", "--verbose"], { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 0, stderr);
  assert.deepEqual(instance.log(), ["POST login.do", "GET sys.scripts.do", "POST sys.scripts.do", "GET logout.do"]);
  assert.deepEqual(instance.unexpected, []);
  assert.deepEqual(json.result, { n: 3 });
  assert.deepEqual(json.logs, ["hi"]);
  assert.equal(json.host, "dev1.service-now.com");
  assert.equal(json.historyFile, path.join(dataDir(env), "history", "dev.jsonl"));
  const [marker, started, finished, ...rest] = readFileSync(json.historyFile, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(rest, []);
  assert.deepEqual([marker.kind, started.kind, finished.kind, finished.id], ["scrubbed", "started", "finished", started.id]);
  assert.equal(started.at, "2026-01-02T03:04:05.000Z");
  assert.ok(!JSON.stringify([started, finished]).includes("pw"), "no password in history");
});

test("run reads the script from the injected stdin", async () => {
  const env = testEnv();
  writeInstance(env, "dev");
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const { exit, json } = await runCli(["run", "-i", "dev", "--no-history"], { env, fetchImpl: instance.fetchImpl, stdin: "return 1;" });
  assert.equal(exit, 0);
  assert.equal(json.result, 1);
  assert.match(instance.calls[2].body.get("script"), /return 1;/);
  assert.equal(existsSync(path.join(dataDir(env), "history")), false);
});

test("a script failure exits 1", async () => {
  const env = testEnv();
  writeInstance(env, "dev");
  const post = scriptError({ message: "bad", line: 2 });
  const { exit, json } = await runCli(["run", scriptFile("throw 1"), "-i", "dev", "--no-history"], {
    env,
    fetchImpl: fakeFetch(scriptsBackground(post)).fetchImpl,
  });
  assert.equal(exit, 1);
  assert.equal(json.failure, "script");
});

test("a protected instance refuses run before any request", async () => {
  const env = testEnv();
  writeInstance(env, "prod", { protected: true });
  const instance = fakeFetch({});
  const { exit, stderr } = await runCli(["run", scriptFile("return 1;"), "-i", "prod"], { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 3);
  assert.match(stderr, /protected/);
  assert.deepEqual(instance.calls, []);
});

test("instances lists profiles without secrets", async () => {
  // B-271: a profile that declares neither counts as confidential, where discover needs a record (B-230).
  const CLASS = { dataClass: "confidential", role: "undeclared", production: "unknown", authorisation: { state: "missing" } };
  const env = testEnv({ AI4SNOW_INSTANCE: "dev" });
  writeInstance(env, "dev", { password: "s3cret-value", dataClass: "none" });
  writeInstance(env, "prod", { protected: true, password: "", dataClass: "none" });
  const { exit, json, stdout } = await runCli(["instances"], { env });
  assert.equal(exit, 0);
  assert.ok(!("dir" in json), "instances names no filesystem path");
  assert.deepEqual(json.instances, [
    { name: "dev", host: "dev1.service-now.com", user: "admin", protected: false, customDomain: false, ...CLASS, ready: true, default: true },
    { name: "prod", host: "prod1.service-now.com", user: "admin", protected: true, customDomain: false, ...CLASS, ready: false, default: false },
  ]);
  assert.ok(!stdout.includes("s3cret-value"));
});

test("guide prints the agent guide", async () => {
  const { exit, stdout } = await runCli(["guide"]);
  assert.equal(exit, 0);
  const version = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version;
  assert.equal(stdout, `<!-- ai-4-snow v${version} -->\n${readFileSync(path.join(root, "skills", "ai-4-snow", "SKILL.md"), "utf8")}`);
});

test("help names the injected config folder; usage and config errors exit 64", async () => {
  const env = testEnv();
  const help = await runCli(["--help"], { env });
  assert.equal(help.exit, 0);
  assert.ok(help.stdout.includes(`Instances live in ${path.join(env.AI4SNOW_HOME, "instances")}/<name>.env`));
  assert.equal((await runCli(["nope"], { env })).exit, 64);
  assert.equal((await runCli(["run", "--bogus"], { env })).exit, 64);
  const noInstance = await runCli(["probe"], { env });
  assert.equal(noInstance.exit, 64);
  assert.match(noInstance.stderr, /No instances configured/);
});

test("a request no test faked fails with 'network disabled in tests'", async () => {
  await assert.rejects(fetch("https://example.com/"), /network disabled in tests/);
  const env = testEnv();
  writeInstance(env, "dev");
  const { exit, json } = await runCli(["run", scriptFile("return 1;"), "-i", "dev", "--no-history"], { env });
  assert.equal(exit, 2);
  assert.equal(json.failure, "transport");
  assert.match(json.message, /network disabled in tests/);
});

test("importing cli.js and every command's module performs no I/O", () => {
  const probe = `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    // Module loading reads files too; count only calls made by code in build/.
    const ours = ${JSON.stringify(pathToFileURL(path.join(root, "build")).href + "/")};
    const touched = [];
    for (const [name, fn] of Object.entries(fs)) {
      if (typeof fn !== "function" || /^[A-Z]/.test(name)) continue;
      fs[name] = function (...args) {
        if (new Error().stack.includes(ours)) touched.push(name);
        return fn.apply(this, args);
      };
    }
    syncBuiltinESMExports();
    const write = process.stdout.write.bind(process.stdout);
    let written = 0;
    process.stdout.write = process.stderr.write = () => { written++; return true; };
    globalThis.fetch = async () => { touched.push("fetch"); throw new Error("no"); };
    const cli = await import(${JSON.stringify(pathToFileURL(path.join(root, "build", "cli.js")).href)});
    const { COMMANDS } = await import(${JSON.stringify(pathToFileURL(path.join(root, "build", "commands", "index.js")).href)});
    for (const command of COMMANDS) if (typeof (await command.load()).handler !== "function") throw new Error(command.name);
    const config = await import(${JSON.stringify(pathToFileURL(path.join(root, "build", "config.js")).href)});
    const before = touched.length;
    config.listInstanceNames({ AI4SNOW_HOME: ${JSON.stringify(root)} });
    write(JSON.stringify({ touched: touched.slice(0, before), written, main: typeof cli.main, detects: touched.length > before }));
  `;
  const out = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", probe], { encoding: "utf8", env: { PATH: process.env.PATH } }));
  assert.equal(out.main, "function");
  assert.equal(out.detects, true, "the probe sees fs calls");
  assert.deepEqual(out.touched, []);
  assert.equal(out.written, 0);
});
