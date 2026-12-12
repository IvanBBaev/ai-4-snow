// Copies the pinned devDependency acorn into vendor/acorn/ (committed, diff-reviewable).
// Run after bumping the exact `acorn` version in package.json and `npm install`:
//   node scripts/vendor-acorn.mjs
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "node_modules", "acorn");
const target = path.join(root, "vendor", "acorn");
const files = [
  ["dist/acorn.mjs", "acorn.mjs"],
  ["dist/acorn.d.mts", "acorn.d.mts"],
  ["LICENSE", "LICENSE"],
];

const pinned = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).devDependencies?.acorn;
const installed = JSON.parse(readFileSync(path.join(source, "package.json"), "utf8")).version;
if (!/^\d+\.\d+\.\d+$/.test(pinned ?? "")) throw new Error(`package.json must pin acorn to an exact version (found ${pinned})`);
if (installed !== pinned) throw new Error(`node_modules/acorn is ${installed}, package.json pins ${pinned}; run npm install first`);

mkdirSync(target, { recursive: true });
const sums = [];
for (const [from, to] of files) {
  copyFileSync(path.join(source, from), path.join(target, to));
  sums.push(
    `${createHash("sha256")
      .update(readFileSync(path.join(target, to)))
      .digest("hex")}  ${to}\n`,
  );
}
writeFileSync(path.join(target, "VERSION"), `${installed}\n`);
writeFileSync(path.join(target, "SHA256SUMS"), sums.join(""));
console.log(`vendored acorn ${installed} into vendor/acorn/`);
