import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MIN_NODE } from "../build/node-guard.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts) => readFileSync(path.join(root, ...parts), "utf8");
const workflowsDir = path.join(root, ".github", "workflows");
const workflows = readdirSync(workflowsDir).filter((name) => /\.ya?ml$/.test(name));

test("source files are checked out with LF line endings on every OS", () => {
  const sources = readdirSync(path.join(root, "src"), { recursive: true }).filter((name) => name.endsWith(".ts"));
  assert.ok(sources.length > 0);
  for (const file of [...sources.map((name) => path.join("src", name)), path.join("skills", "ai-4-snow", "SKILL.md")]) {
    assert.equal(read(file).includes("\r"), false, `${file} contains CR`);
  }
  assert.match(read(".gitattributes"), /^\* text=auto eol=lf$/m);
});

test("every workflow action is pinned to a full commit SHA with its version in a comment", () => {
  assert.ok(workflows.includes("ci.yml"));
  let pinned = 0;
  for (const name of workflows) {
    for (const line of readFileSync(path.join(workflowsDir, name), "utf8").split("\n")) {
      const uses = /^\s*(?:-\s+)?uses:\s*(\S+)(.*)$/.exec(line);
      if (!uses || uses[1].startsWith("./")) continue;
      assert.match(uses[1], /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/, `${name}: ${line.trim()}`);
      assert.match(uses[2], /^\s+#\s*v\d/, `${name}: ${line.trim()} lacks a version comment`);
      pinned++;
    }
  }
  assert.ok(pinned > 0);
});

test("the licence is MIT in LICENSE and package.json, and the tarball carries it (OD-03, B-501)", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.license, "MIT");
  assert.equal(pkg.private, true);
  assert.ok(pkg.files.includes("LICENSE"));
  assert.match(read("LICENSE"), /^MIT License\n\nCopyright \(c\) \d{4} \S/);
  assert.ok(read("LICENSE").includes(pkg.author.replace(/ <.*>$/, "")), "the copyright line names the package author");
});

test("the Node floor agrees across engines, the runtime guard and the CI matrix", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.engines.node, ">=22.13");
  assert.ok(MIN_NODE.startsWith("22.13."), MIN_NODE);
  assert.match(pkg.packageManager, /^npm@\d+\.\d+\.\d+$/);
  assert.match(read(".github", "workflows", "ci.yml"), new RegExp(`node: \\[.*'${MIN_NODE.replaceAll(".", "\\.")}'`));
});

test("CI runs on work branches before merge, and runs on main are never cancelled (OD-26)", () => {
  const ci = read(".github", "workflows", "ci.yml");
  assert.match(ci, /^\s+branches: \[main, 'wp\/\*\*'\]$/m);
  assert.match(ci, /^\s+cancel-in-progress: \$\{\{ github\.ref != 'refs\/heads\/main' \}\}$/m);
});

test("a claim push (a new wp/** branch without commits) runs no CI job, every other push does (B-118)", () => {
  const ci = read(".github", "workflows", "ci.yml");
  const guards = ci.match(/^\s+if: .*$/gm) ?? [];
  assert.deepEqual(guards, ["    if: ${{ !(github.event_name == 'push' && github.event.created && toJSON(github.event.commits) == '[]') }}"]);
  // The guard sits on the first job; pack-smoke needs it, so it is skipped with it.
  assert.match(ci, /^jobs:\n(?:\s+#.*\n)*?  check:\n(?:\s+#.*\n)*\s+if: /m);
  assert.match(ci, /^\s+needs: check$/m);
});

test("installs never run package scripts", () => {
  assert.match(read(".npmrc"), /^ignore-scripts=true$/m);
  assert.match(read(".github", "workflows", "ci.yml"), /^\s*- run: npm ci --ignore-scripts$/m);
});
