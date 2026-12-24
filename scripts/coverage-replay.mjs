// The one "test file" of the coverage merge (CHORE-016, scripts/coverage.mjs): it gives Node's test runner the V8 coverage that
// the shards' processes left, each process as a file of its own, as if they had run under this runner. Node then writes the report
// it would have written after one whole run, branches included. COVERAGE_REPORTS is the JSON list of the shards' files.
import { createReadStream, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

const folder = process.env.NODE_V8_COVERAGE;
if (!folder) throw new Error("run by scripts/coverage.mjs merge, under Node's test coverage");
let written = 0;
for (const report of JSON.parse(process.env.COVERAGE_REPORTS)) {
  for await (const line of createInterface({ input: createReadStream(report, "utf8"), crlfDelay: Infinity })) {
    // The names Node reads: process number, time in milliseconds, sequence.
    if (line) writeFileSync(path.join(folder, `coverage-${++written}-1700000000000-0.json`), line);
  }
}
