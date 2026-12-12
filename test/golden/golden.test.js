import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { goldenFiles } from "../support/server-scripts.mjs";
import { isGolden } from "./update.mjs";

const dir = path.dirname(fileURLToPath(import.meta.url));
const HINT = "if the change is intended, run `npm run golden:update` and review the diff";

test("the golden set matches the generated scripts: none missing, none stale", () => {
  const files = goldenFiles();
  assert.ok("wrapper-v2.js" in files && "instance.js" in files);
  assert.deepEqual(readdirSync(dir).filter(isGolden).sort(), Object.keys(files).sort(), HINT);
});

test("the wrapper and every discovery script match their golden file byte for byte", () => {
  for (const [name, text] of Object.entries(goldenFiles())) {
    assert.equal(text, readFileSync(path.join(dir, name), "utf8"), `${name} drifted; ${HINT}`);
  }
});
