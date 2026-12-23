import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadedFiles } from "./support/loaded-files.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const skip = !process.env.npm_execpath && "needs npm_execpath (run via npm test)";

let listed;
// `npm test` has just built build/, so the dry run skips prepack.
function packedFiles() {
  if (listed) return listed;
  const packed = spawnSync(process.execPath, [process.env.npm_execpath, "pack", "--dry-run", "--json", "--ignore-scripts"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(packed.status, 0, packed.stderr);
  listed = JSON.parse(packed.stdout)[0].files.map((file) => file.path.replaceAll("\\", "/"));
  return listed;
}

test("the npm pack file list equals test/pack-files.txt", { skip }, () => {
  const expected = readFileSync(path.join(root, "test", "pack-files.txt"), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  const actual = packedFiles();
  const missing = expected.filter((file) => !actual.includes(file));
  const extra = actual.filter((file) => !expected.includes(file));
  assert.deepEqual({ missing, extra }, { missing: [], extra: [] }, "update test/pack-files.txt if the change is intended");
});

test("the tarball holds no sources, tests, docs, CI, harness, env, map or declaration files", { skip }, () => {
  const forbidden = [
    /^(src|test|docs|scripts|\.github|\.claude|node_modules)\//,
    /(^|\/)(CLAUDE(\.local)?\.md|WORKLOG\.md)$/,
    /(^|\/)\.env(\.|$)/,
    /\.(map|tgz)$/,
    /^build\/.*\.d\.ts$/,
    // The analyzer's modules are in its bundle (FIX-160); attempts.js is the CLI's own.
    /^build\/analyzer\/(?!attempts\.js$)/,
  ];
  for (const file of packedFiles()) {
    for (const pattern of forbidden) assert.doesNotMatch(file, pattern);
  }
});

test("every module and data file the installed CLI can load is in the tarball, and the analyzer only as its bundle (FIX-160)", { skip }, () => {
  const files = new Set(packedFiles());
  const loaded = loadedFiles(path.join(root, "build", "bin.js")).map((file) => path.relative(root, file).split(path.sep).join("/"));
  assert.ok(loaded.length > 100 && loaded.includes("build/analyzer.js"), `${loaded.length} files`);
  assert.deepEqual(
    loaded.filter((file) => !files.has(file)),
    [],
  );
});

test("the tarball ships the bin, the guide, every schema and the whole vendored acorn", { skip }, () => {
  const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  const files = packedFiles();
  const needed = [
    pkg.bin["ai-4-snow"].replace(/^\.\//, ""),
    "skills/ai-4-snow/SKILL.md",
    ...readdirSync(path.join(root, "schemas")).map((name) => `schemas/${name}`),
    ...readdirSync(path.join(root, "vendor", "acorn")).map((name) => `vendor/acorn/${name}`),
  ];
  for (const file of needed) assert.ok(files.includes(file), file);
});
