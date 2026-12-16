// Rewrites the golden files from the current build: npm run golden:update.
// Review the diff: every changed byte is posted to the instance. Then rewrites the analyzer's
// golden `check` outputs (test/analyzer/golden/*.json) and the cards (test/golden/cards/*.txt, B-912) by
// running their tests with UPDATE_GOLDEN=1.
import { spawnSync } from "node:child_process";
import { readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { goldenFiles } from "../support/server-scripts.mjs";

const dir = path.dirname(fileURLToPath(import.meta.url));
export const isGolden = (name) => name.endsWith(".js") && !name.endsWith(".test.js");

if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const files = goldenFiles();
  for (const name of readdirSync(dir).filter(isGolden)) if (!(name in files)) rmSync(path.join(dir, name));
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
  console.log(`${Object.keys(files).length} golden files written to ${path.relative(process.cwd(), dir) || "."}`);
  const rewrite = (test) =>
    spawnSync(process.execPath, ["--import", pathToFileURL(path.join(dir, "../support/no-network.mjs")).href, "--test", "--test-reporter=dot", path.join(dir, test)], {
      env: { ...process.env, UPDATE_GOLDEN: "1" },
      stdio: "inherit",
    });
  const analyzer = rewrite("../analyzer/golden.test.js");
  if (analyzer.status !== 0) process.exit(analyzer.status ?? 1);
  console.log(`analyzer golden outputs written to ${path.relative(process.cwd(), path.join(dir, "../analyzer/golden")) || "."}`);
  const cards = rewrite("../story/card.test.js");
  if (cards.status !== 0) process.exit(cards.status ?? 1);
  console.log(`card goldens written to ${path.relative(process.cwd(), path.join(dir, "cards")) || "."}`);
}
