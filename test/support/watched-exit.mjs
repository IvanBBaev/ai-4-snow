// Preloaded through NODE_OPTIONS by test/bin.test.js's watch-mode tests: the process that node's
// watch mode runs (WATCH_REPORT_DEPENDENCIES set) prints its exit code, which the watcher does not
// show. The write is synchronous: an exit listener cannot wait.
import { writeSync } from "node:fs";

if (process.env.WATCH_REPORT_DEPENDENCIES) {
  process.on("exit", (code) => writeSync(1, `watched process exited with ${code}\n`));
}
