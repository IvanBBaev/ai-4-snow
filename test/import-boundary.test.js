// What the CLI's modules may load (B-123, CLI-SPLIT). `history`, `redact`, `untrusted` and `config` never reach output.ts,
// and the module of `kb`, which agents run without asking (R-09), holds no way to an instance. The walk follows static
// imports, re-exports and import() alike; an import() of a computed name stops it.
import assert from "node:assert/strict";
import { appendFileSync, cpSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { COMMANDS } from "../build/commands/index.js";
import { loadedFiles } from "./support/loaded-files.mjs";
import { tempDir } from "./support/tmp.mjs";

const BUILD = fileURLToPath(new URL("../build/", import.meta.url));

/** Each module, what its closure must not hold, and a file it does hold, so that a walk that finds nothing fails. */
const BOUNDARIES = [
  { from: "history.js", never: ["output.js"], holds: "keys.js" },
  { from: "redact.js", never: ["output.js"], holds: "mask/index.js" },
  { from: "untrusted.js", never: ["output.js"], holds: "untrusted.js" },
  { from: "config.js", never: ["output.js"], holds: "errors.js" },
  { from: "commands/kb.js", never: ["http.js", "session.js", "runner.js"], holds: "knowledge/store.js" },
];

/** What `from` of the build at `build` can load, as paths from there. */
const closure = (build, from) => loadedFiles(path.join(build, from)).map((file) => path.relative(build, file).split(path.sep).join("/"));

/** A copy of the build, with the vendored files it imports beside it, for a test to plant a line in. */
function buildCopy() {
  const dir = tempDir("ai4snow-boundary-");
  for (const part of ["build", "vendor"]) cpSync(path.join(BUILD, "..", part), path.join(dir, part), { recursive: true });
  return path.join(dir, "build");
}

/** The boundaries the build at `build` crosses, each as "<module> loads <file>". */
function crossings(build) {
  return BOUNDARIES.flatMap(({ from, never, holds }) => {
    const files = closure(build, from);
    assert.ok(files.includes(holds), `the walk from ${from} reaches ${holds}`);
    return never.filter((file) => files.includes(file)).map((file) => `${from} loads ${file}`);
  });
}

test("history, redact, untrusted and config never load output, and the kb command's module holds no http, session or runner", () => {
  assert.deepEqual(crossings(BUILD), []);
  // The names above are the modules' real ones: the commands that do contact an instance hold them.
  const run = closure(BUILD, "commands/run.js");
  for (const file of BOUNDARIES.flatMap(({ never }) => never)) assert.ok(run.includes(file), file);
});

test("a crossing is found as an import, a re-export or an import(), in the module itself or behind another", () => {
  for (const [file, line, found] of [
    ["config.js", 'import "./output.js";', ["history.js loads output.js", "config.js loads output.js"]],
    ["redact.js", 'export * from "./output.js";', ["redact.js loads output.js"]],
    ["untrusted.js", 'export const late = () => import("./output.js");', ["untrusted.js loads output.js"]],
    [
      "knowledge/store.js",
      'export { withExecutor } from "../runner.js";',
      ["http.js", "session.js", "runner.js"].map((name) => `commands/kb.js loads ${name}`),
    ],
    ["cli/context.js", 'export const late = () => import("../http.js");', ["commands/kb.js loads http.js"]],
  ]) {
    const build = buildCopy();
    appendFileSync(path.join(build, file), `\n${line}\n`);
    const crossed = crossings(build);
    for (const crossing of found) assert.ok(crossed.includes(crossing), `${file} with ${line}: ${crossed.join(", ") || "no crossing"}`);
  }
});

test("an import() of a computed name stops the walk: nothing past it is known", () => {
  const build = buildCopy();
  appendFileSync(path.join(build, "config.js"), "\nexport const late = (name) => import(name);\n");
  assert.throws(() => crossings(build), /config\.js: an import\(\) of a computed name/);
});

test("the dispatcher reaches a command's module only by its row's import(), one module per row", () => {
  const text = readFileSync(path.join(BUILD, "commands", "index.js"), "utf8");
  assert.deepEqual(
    [...text.matchAll(/load: \(\) => import\("\.\/([a-z-]+)\.js"\)/g)].map(([, name]) => name),
    COMMANDS.map(({ name }) => name),
  );
  // A static import of a command's module, anywhere outside src/commands/, would load it with every command.
  const statically = /^\s*(?:import|export)\s[^"']*["'][^"']*commands\/(?!index\.js)[^"']*["']/m;
  assert.match('import { handler } from "./commands/kb.js";', statically);
  for (const file of closure(BUILD, "cli.js")) {
    if (file.endsWith(".js") && file !== "analyzer.js" && !file.startsWith("commands/"))
      assert.doesNotMatch(readFileSync(path.join(BUILD, file), "utf8"), statically, file);
  }
  // Nor does one command load another's: a command's module has no static import of a file beside it.
  const beside = /^\s*(?:import|export)\s[^"']*["'](?:\.\/|[^"']*commands\/)[^"']*["']/m;
  for (const from of ["./run.js", "../commands/run.js"]) assert.match(`import { runCommand } from "${from}";`, beside);
  for (const { name } of COMMANDS) assert.doesNotMatch(readFileSync(path.join(BUILD, "commands", `${name}.js`), "utf8"), beside, name);
  assert.doesNotMatch(text, /^\s*import\s[^"']*["']\.\/[^"']*["']/m, "the registry imports no command's module statically");
});
