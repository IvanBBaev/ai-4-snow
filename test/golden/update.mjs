// Rewrites the golden files from the current build: npm run golden:update.
// Review the diff: every changed byte is posted to the instance.
import { readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { goldenFiles } from "../support/server-scripts.mjs";

const dir = path.dirname(fileURLToPath(import.meta.url));
export const isGolden = (name) => name.endsWith(".js") && !name.endsWith(".test.js");

if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const files = goldenFiles();
  for (const name of readdirSync(dir).filter(isGolden)) if (!(name in files)) rmSync(path.join(dir, name));
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
  console.log(`${Object.keys(files).length} golden files written to ${path.relative(process.cwd(), dir) || "."}`);
}
