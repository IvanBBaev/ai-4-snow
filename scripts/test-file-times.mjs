// A test reporter for scripts/coverage.mjs (FIX-209): the wall time of each test file, as one JSON object at the end of
// the run. The spec reporter names a file only when it fails, so no CI log gave a passing file's time (FIX-151's limit).
// It only records: it never throws, and a pass, a fail and the exit code stay the test runner's. A CI shard takes the names
// as the files it ran (CHORE-016, scripts/ci-shards.mjs), so one that is left out fails it.
import path from "node:path";

export default async function* testFileTimes(source) {
  const times = {};
  for await (const { type, data } of source) {
    try {
      // A file is a test of its own at nesting 0, named by its path, and its test:complete comes whether it passes or not.
      if (type === "test:complete" && data.nesting === 0 && typeof data.name === "string" && data.file && path.resolve(data.name) === path.resolve(data.file)) {
        times[path.relative(process.cwd(), data.file).split(path.sep).join("/")] = Math.round(Number(data.details?.duration_ms) || 0);
      }
    } catch {
      // A time that cannot be read is left out.
    }
  }
  yield `${JSON.stringify(times)}\n`;
}
