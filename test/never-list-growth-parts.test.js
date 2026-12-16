// Each of FIX-065's growth forms runs once across the two parts of never-list-growth (FIX-154; FIX-222 folds this
// check into test/split-parts.test.js). Each part is loaded with node:test replaced by FIX-246's recorder
// (test/support/test-titles.mjs), so no test runs here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { GROWTH } from "./support/never-growth.mjs";
import { uninstrumentedEnv } from "./support/timing.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const IMPORTS = ["no-network.mjs", "test-titles.mjs"].flatMap((name) => ["--import", pathToFileURL(path.join(root, "test", "support", name)).href]);
const PARTS = ["test/never-list-growth-1.test.js", "test/never-list-growth-2.test.js"];

/** The tests that `part` defines, each `{ title, kind }`, read without running one. */
const testsOf = (part) =>
  JSON.parse(
    execFileSync(process.execPath, [...IMPORTS, part], { cwd: root, env: uninstrumentedEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
      .trim()
      .split("\n")
      .at(-1),
  );

test("each of FIX-065's growth forms runs once across the two parts of never-list-growth, and none is skipped (FIX-154)", () => {
  const tests = PARTS.flatMap((part) => testsOf(part).map((t) => ({ part, ...t })));
  for (const part of PARTS)
    assert.ok(
      tests.some((t) => t.part === part),
      `${part} defines no test`,
    );
  const titleOf = (form) => `a listed table name split over ${form} is refused as its row on both paths, on every profile, under every flag (FIX-065)`;
  const found = Object.keys(GROWTH).map((form) => {
    const hits = tests.filter((t) => t.title === titleOf(form));
    return [form, hits.length, hits.map((t) => t.kind).join(",")];
  });
  assert.deepEqual(
    found.filter(([, n, kinds]) => n !== 1 || kinds !== "test"),
    [],
  );
  assert.equal(tests.length, Object.keys(GROWTH).length);
});
