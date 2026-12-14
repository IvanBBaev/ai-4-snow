// `ai-4-snow scratch` (B-415): creates ./.ai4snow/ (0700, .gitignore of `*`) through the workdir helper with no
// request, leaves an existing .gitignore as it is, refuses a link on the path (exit 64, nothing written), and
// `agent install --project` creates the folder the same way.
import { test } from "node:test";
import assert from "node:assert/strict";
import { lstatSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runCli } from "../support/cli.mjs";
import { fakeFetch } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";

const scratch = (cwd, args = []) => {
  const net = fakeFetch({});
  return runCli(["scratch", ...args], { cwd: () => cwd, fetchImpl: net.fetchImpl }).then((result) => ({
    ...result,
    calls: net.calls,
    unexpected: net.unexpected,
  }));
};

test("in a fresh folder scratch creates .ai4snow/ (0700) and a .gitignore of `*`, makes no request and prints one scratch.v1 document", async () => {
  const cwd = tempDir("ai4snow-scratch-");
  const { exit, json, stdout, calls, unexpected } = await scratch(cwd);
  assert.equal(exit, 0, stdout);
  assert.deepEqual([calls, unexpected], [[], []]);
  const dir = path.join(cwd, ".ai4snow");
  assert.deepEqual(json, { v: 1, command: "scratch", ok: true, path: dir, files: [".gitignore"], reserved: { file: null } });
  assert.equal(stdout.trim().split("\n").length, 1);
  if (process.platform !== "win32") assert.equal(lstatSync(dir).mode & 0o777, 0o700);
  assert.equal(readFileSync(path.join(dir, ".gitignore"), "utf8"), "*\n");
});

test("scratch names the story it is given, and refuses a name that is not a story id", async () => {
  const cwd = tempDir("ai4snow-scratch-");
  assert.equal((await scratch(cwd, ["demo-story"])).json.story, "demo-story");
  const refused = await scratch(cwd, ["../x"]);
  assert.deepEqual([refused.exit, refused.json.failure], [64, "usage"]);
});

test("an existing .gitignore and the files beside it stay byte-identical; the files are listed", async () => {
  const cwd = tempDir("ai4snow-scratch-");
  const dir = path.join(cwd, ".ai4snow");
  mkdirSync(dir);
  writeFileSync(path.join(dir, ".gitignore"), "# mine\n!keep.js\r\n");
  writeFileSync(path.join(dir, "count.js"), "return 1;");
  const { exit, json } = await scratch(cwd);
  assert.equal(exit, 0);
  assert.equal(readFileSync(path.join(dir, ".gitignore"), "utf8"), "# mine\n!keep.js\r\n");
  assert.equal(readFileSync(path.join(dir, "count.js"), "utf8"), "return 1;");
  assert.deepEqual(json.files, [".gitignore", "count.js"]);
  assert.deepEqual((await scratch(cwd)).json, json, "running it again changes nothing");
});

for (const [name, setup] of [
  ["a link to a folder", (cwd, outside) => symlinkSync(outside, path.join(cwd, ".ai4snow"), "dir")],
  ["a dangling link", (cwd) => symlinkSync(path.join(cwd, "nowhere"), path.join(cwd, ".ai4snow"))],
]) {
  test(`with .ai4snow ${name}, scratch exits 64 and writes nothing`, async (t) => {
    if (process.platform === "win32") return t.skip("links need privileges on Windows");
    const cwd = tempDir("ai4snow-scratch-");
    const outside = tempDir("ai4snow-outside-");
    setup(cwd, outside);
    const { exit, json, calls } = await scratch(cwd);
    assert.deepEqual([exit, json.failure, calls], [64, "usage", []]);
    assert.match(json.message, /is a link/);
    assert.deepEqual(readdirSync(outside), []);
    assert.deepEqual(readdirSync(cwd), [".ai4snow"]);
  });
}

test("with .ai4snow a file, scratch exits 64 and leaves it", async () => {
  const cwd = tempDir("ai4snow-scratch-");
  writeFileSync(path.join(cwd, ".ai4snow"), "x");
  const { exit, json } = await scratch(cwd);
  assert.deepEqual([exit, json.failure], [64, "usage"]);
  assert.equal(readFileSync(path.join(cwd, ".ai4snow"), "utf8"), "x");
});

test("scratch takes no option and at most one argument", async () => {
  const cwd = tempDir("ai4snow-scratch-");
  for (const args of [["a", "b"], ["--write"]]) assert.equal((await scratch(cwd, args)).exit, 64, args.join(" "));
  assert.deepEqual(readdirSync(cwd), []);
});

test("agent install --project creates .ai4snow/ through the same helper; a dry run and a link write nothing", async () => {
  const project = tempDir("ai4snow-project-");
  const dry = await runCli(["agent", "install", "--project", project, "--dry-run"]);
  assert.equal(dry.exit, 0, dry.stdout);
  assert.deepEqual(readdirSync(project), []);
  const done = await runCli(["agent", "install", "--project", project]);
  assert.equal(done.exit, 0, done.stdout);
  const dir = path.join(project, ".ai4snow");
  if (process.platform !== "win32") assert.equal(lstatSync(dir).mode & 0o777, 0o700);
  assert.equal(readFileSync(path.join(dir, ".gitignore"), "utf8"), "*\n");
  if (process.platform === "win32") return;
  const linked = tempDir("ai4snow-project-");
  const outside = tempDir("ai4snow-outside-");
  symlinkSync(outside, path.join(linked, ".ai4snow"), "dir");
  const refused = await runCli(["agent", "install", "--project", linked]);
  assert.deepEqual([refused.exit, refused.json.failure], [64, "usage"]);
  assert.deepEqual(readdirSync(linked), [".ai4snow"]);
  assert.deepEqual(readdirSync(outside), []);
});
