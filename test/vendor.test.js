import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const vendor = path.join(root, "vendor", "acorn");
const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const files = { "acorn.mjs": "dist/acorn.mjs", "acorn.d.mts": "dist/acorn.d.mts", LICENSE: "LICENSE" };

test("acorn is vendored, not a runtime dependency", () => {
  assert.deepEqual(Object.keys(pkg.dependencies ?? {}), []);
  assert.match(pkg.devDependencies.acorn, /^\d+\.\d+\.\d+$/, "the devDependency is pinned exactly");
  assert.ok(pkg.files.includes("vendor"));
  assert.equal(readFileSync(path.join(vendor, "VERSION"), "utf8"), `${pkg.devDependencies.acorn}\n`);
  assert.match(readFileSync(path.join(vendor, "LICENSE"), "utf8"), /^MIT License/);
  assert.match(readFileSync(path.join(root, "NOTICE"), "utf8"), /acorn — vendor\/acorn\/[\s\S]*MIT/);
});

test("the vendored copy matches its SHA256SUMS and the pinned devDependency byte for byte", () => {
  const installed = path.join(root, "node_modules", "acorn");
  assert.equal(JSON.parse(readFileSync(path.join(installed, "package.json"), "utf8")).version, pkg.devDependencies.acorn);
  const sums = Object.fromEntries(
    readFileSync(path.join(vendor, "SHA256SUMS"), "utf8").trim().split("\n").map((line) => line.split("  ").reverse()),
  );
  assert.deepEqual(Object.keys(sums).sort(), Object.keys(files).sort());
  for (const [name, from] of Object.entries(files)) {
    assert.equal(sha256(path.join(vendor, name)), sums[name], `${name} matches SHA256SUMS`);
    assert.equal(sha256(path.join(installed, from)), sums[name], `${name} matches node_modules/acorn/${from}`);
  }
});

test("the vendored acorn imports from build/ and parses at ES5", async () => {
  const fromBuild = new URL("../vendor/acorn/acorn.mjs", pathToFileURL(path.join(root, "build", "bin.js")));
  const acorn = await import(fromBuild.href);
  assert.equal(acorn.version, pkg.devDependencies.acorn);
  const ast = acorn.parse("var gr = new GlideRecord('incident');\ngr.query();", { ecmaVersion: 5, locations: true });
  assert.equal(ast.body.length, 2);
  assert.throws(() => acorn.parse("let x = 1;", { ecmaVersion: 5 }), SyntaxError);
});

test("npm pack ships vendor/acorn", { skip: !process.env.npm_execpath && "needs npm_execpath (run via npm test)" }, () => {
  const packed = spawnSync(process.execPath, [process.env.npm_execpath, "pack", "--dry-run", "--json", "--ignore-scripts"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(packed.status, 0, packed.stderr);
  const listed = JSON.parse(packed.stdout)[0].files.map((file) => file.path);
  for (const name of [...Object.keys(files), "VERSION", "SHA256SUMS"]) assert.ok(listed.includes(`vendor/acorn/${name}`), name);
});
