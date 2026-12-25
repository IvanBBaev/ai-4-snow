import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadedFiles } from "./support/loaded-files.mjs";
import { expectedPackFiles } from "./support/pack-list.mjs";
import { tempDir } from "./support/tmp.mjs";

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

test("the npm pack file list equals the one derived from the sources and test/pack-files.txt (B-123)", { skip }, () => {
  const expected = expectedPackFiles();
  const actual = packedFiles();
  const missing = expected.filter((file) => !actual.includes(file));
  const extra = actual.filter((file) => !expected.includes(file));
  assert.deepEqual({ missing, extra }, { missing: [], extra: [] }, "see test/support/pack-list.mjs if the change is intended");
});

test("the derived list takes a new source, data file, schema and skill topic by itself, and no file that only lies beside them (B-123)", () => {
  const copy = tempDir("ai4snow-pack-list-");
  const put = (file, text = "x\n") => {
    mkdirSync(path.dirname(path.join(copy, file)), { recursive: true });
    writeFileSync(path.join(copy, file), text);
  };
  for (const dir of ["src", "schemas", "skills/ai-4-snow", "vendor/acorn"]) cpSync(path.join(root, dir), path.join(copy, dir), { recursive: true });
  put("test/pack-files.txt", readFileSync(path.join(root, "test", "pack-files.txt"), "utf8"));
  const before = expectedPackFiles(copy);
  assert.deepEqual(before, expectedPackFiles(), "the copy derives the same list");
  put("src/commands/planted.ts", "export {};\n");
  put("src/story/data/planted.v1.json", "{}\n");
  put("schemas/planted.v1.json", "{}\n");
  put("skills/ai-4-snow/planted.md", "# Planted\n\nPrinted by `ai-4-snow guide planted`.\n");
  const added = ["build/commands/planted.js", "build/story/data/planted.v1.json", "schemas/planted.v1.json", "skills/ai-4-snow/planted.md"];
  assert.deepEqual(expectedPackFiles(copy), [...before, ...added].sort());
  // npm would pack each of these but the first three (the bundle holds the analyzer): none is expected, so the test above fails on it.
  for (const file of [
    "src/analyzer/planted.ts",
    "src/analyzer/data/planted.json",
    "src/notes.md",
    "schemas/notes.md",
    "schemas/run.v1.json.orig",
    "skills/ai-4-snow/WORKLOG.md",
    "skills/ai-4-snow/.DS_Store",
    "vendor/acorn/planted.mjs",
    "vendor/planted/index.js",
  ])
    put(file);
  assert.deepEqual(expectedPackFiles(copy), [...before, ...added].sort());
  // A vendored file its checksums list stays expected when it is gone.
  rmSync(path.join(copy, "vendor", "acorn", "acorn.mjs"));
  assert.ok(expectedPackFiles(copy).includes("vendor/acorn/acorn.mjs"));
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
