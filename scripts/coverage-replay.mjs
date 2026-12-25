// The one "test file" of the run that writes the coverage report (CHORE-016, scripts/coverage.mjs), of a whole run and of the merge of
// its shards: it gives Node's test runner the V8 coverage that the tests' processes left, joined into that of one process
// (CHORE-019), since Node's own joining depends on the order of the files. COVERAGE_REPORTS is the JSON list of the files with it.
import { createReadStream, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { CoverageJoin } from "./coverage-join.mjs";

const folder = process.env.NODE_V8_COVERAGE;
if (!folder) throw new Error("run by scripts/coverage.mjs, under Node's test coverage");
const join = new CoverageJoin();
for (const report of JSON.parse(process.env.COVERAGE_REPORTS)) {
  for await (const line of createInterface({ input: createReadStream(report, "utf8"), crlfDelay: Infinity })) {
    if (line) join.add(JSON.parse(line));
  }
}
// The name Node reads: process number, time in milliseconds, sequence.
writeFileSync(path.join(folder, "coverage-1-1700000000000-0.json"), JSON.stringify(join.result()));
