// Lists the tests that a test file defines without running one (FIX-246; test/split-parts.test.js reads it):
// `node --import ./test/support/test-titles.mjs <file>` loads <file> with node:test replaced by
// test/support/test-titles-recorder.mjs, which prints each test's title and kind as JSON when the process exits.
import { register } from "node:module";

register("./test-titles-hooks.mjs", import.meta.url);
