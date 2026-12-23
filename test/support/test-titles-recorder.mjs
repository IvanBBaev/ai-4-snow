// Stands in for node:test when test-titles.mjs lists a file's tests: each call is recorded with its title and its kind
// (`test`, `skip`, `todo` or `only`), and no test body runs. A file that imports more of node:test than this fails to
// load, which names what to add here.
import { writeFileSync } from "node:fs";

const tests = [];

const recorder = (kind) => (name, options) => {
  const title = typeof name === "string" ? name : (name?.name ?? "");
  const flagged = typeof options === "object" && options !== null ? (options.skip ? "skip" : options.todo ? "todo" : undefined) : undefined;
  tests.push({ title, kind: flagged ?? kind });
};

export const test = Object.assign(recorder("test"), { skip: recorder("skip"), todo: recorder("todo"), only: recorder("only") });
export const it = test;
export default test;
/** A hook runs nothing here: test/support/tmp.mjs registers its cleanup with `after` (FIX-222), quality.test.js its knowledge with `before` (CHORE-013). */
export const after = () => {};
export const before = () => {};

// To the file that TEST_TITLES_OUT names, where it is set: on macOS stdout into a pipe is written asynchronously, so a
// long list written at exit is cut (FIX-222: bypass.test.js's 514 KB at 96 KiB).
process.on("exit", () => {
  const text = `${JSON.stringify(tests)}\n`;
  if (process.env.TEST_TITLES_OUT) writeFileSync(process.env.TEST_TITLES_OUT, text);
  else process.stdout.write(text);
});
