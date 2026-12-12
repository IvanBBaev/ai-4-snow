// Golden analyzer outputs: `check` on fixed scripts must not change unless intended.
// Regenerate with `npm run golden:update` (or UPDATE_GOLDEN=1 on this test), then review the diff.
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runCli, testEnv } from "../support/cli.mjs";
import { tempDir } from "../support/tmp.mjs";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "golden");

for (const file of readdirSync(dir)
  .filter((name) => name.endsWith(".js"))
  .sort()) {
  test(`golden check output: ${file}`, async () => {
    // Checked from a .ai4snow/ folder, so the findings quote the script (OD-37).
    const work = tempDir("ai4snow-golden-");
    mkdirSync(path.join(work, ".ai4snow"));
    copyFileSync(path.join(dir, file), path.join(work, ".ai4snow", file));
    const { exit, stdout } = await runCli(["check", `.ai4snow/${file}`], { env: testEnv(), cwd: () => work });
    const actual = `${JSON.stringify({ exit, output: JSON.parse(stdout) }, null, 2)}\n`;
    const expectedFile = path.join(dir, file.replace(/\.js$/, ".json"));
    if (process.env.UPDATE_GOLDEN === "1" || !existsSync(expectedFile)) writeFileSync(expectedFile, actual);
    assert.equal(actual, readFileSync(expectedFile, "utf8"));
  });
}
