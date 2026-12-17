// Stands in for node:test when test-titles.mjs lists a file's tests: each call is recorded with its title and its kind
// (`test`, `skip`, `todo` or `only`), and no test body runs. A file that imports more of node:test than this fails to
// load, which names what to add here.
const tests = [];

const recorder = (kind) => (name, options) => {
  const title = typeof name === "string" ? name : (name?.name ?? "");
  const flagged = typeof options === "object" && options !== null ? (options.skip ? "skip" : options.todo ? "todo" : undefined) : undefined;
  tests.push({ title, kind: flagged ?? kind });
};

export const test = Object.assign(recorder("test"), { skip: recorder("skip"), todo: recorder("todo"), only: recorder("only") });
export const it = test;
export default test;

process.on("exit", () => process.stdout.write(`${JSON.stringify(tests)}\n`));
