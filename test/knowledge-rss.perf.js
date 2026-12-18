// Budget tests run alone, one file at a time, after the main suite (`npm run test:perf`): a peak
// measured while dozens of test files share the machine says more about the runner than the code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tempDir } from "./support/tmp.mjs";

test("a discover of 300k rows through a fake executor peaks under 90 MB RSS above the process's own footprint", { timeout: 120_000 }, async (t) => {
  // In its own process, so the peak RSS is the discover's alone: the helper reports the peak before
  // the discover (Node's footprint, which differs by version and runner) and after it. The heap is capped, so a
  // discover that held the rows would fail outright; without the cap the peak depends on each
  // Node version's GC sizing (Node 24 keeps far larger young generations) more than on the code.
  const script = fileURLToPath(new URL("./support/discover-rss.mjs", import.meta.url));
  const flags = ["--max-old-space-size=64", "--max-semi-space-size=4"];
  const out = JSON.parse(execFileSync(process.execPath, [...flags, script, tempDir("ai4snow-rss-"), "300000"], { encoding: "utf8" }));
  assert.equal(out.ok, true, out.message);
  assert.equal(out.counts.fields, 300_000);
  if (!(out.maxRssMb > 0)) return t.skip("this platform reports no peak RSS (process.resourceUsage().maxRSS)");
  const grown = out.maxRssMb - out.baselineRssMb;
  assert.ok(grown < 90, `peak RSS ${out.maxRssMb} MB, ${grown} MB above the ${out.baselineRssMb} MB before the discover`);
});
