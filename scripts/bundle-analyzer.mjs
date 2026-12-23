#!/usr/bin/env node
// Bundles the analyzer into build/analyzer.js, the one file of it that the CLI loads (FIX-160). The last step of
// `npm run build`, over tsc's output: node scripts/bundle-analyzer.mjs [--root <folder>] [--out <file>]
//
// The bundle holds build/analyzer/entry.js and every module and data file of build/analyzer/ it reaches. All else it
// reaches stays an import, never a copy: the CLI loads those modules too, and some keep state that both must share
// (src/untrusted.ts's record of the instance text a verdict quotes, src/mask/'s memo), and the vendored parser stays
// the reviewed file with its licence beside it. The tests keep importing the modules of build/analyzer/, which the
// package leaves out; test/analyzer/bundle.test.js compares both.
//
// This code decides what may run, so nothing here falls back: build/analyzer.js is removed first and written only
// after every check, and without it the CLI does not start. The checks: the bundler is the pinned one; the modules
// load; each import is a static one of a listed kind; nothing outside the bundle imports the analyzer back; the bundle
// evaluates the modules in the order the engine does; it imports and exports exactly what the modules do.
import { existsSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { parse } from "acorn";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { values } = parseArgs({ options: { root: { type: "string" }, out: { type: "string" } } });
const root = realpathSync(values.root ?? REPO);
const build = path.join(root, "build");
const analyzer = path.join(build, "analyzer");
const entry = path.join(analyzer, "entry.js");
const out = values.out ? path.resolve(values.out) : path.join(build, "analyzer.js");

const slashed = (file) => file.split(path.sep).join("/");
const named = (file) => slashed(path.relative(root, file));
const inside = (folder, file) => file.startsWith(`${folder}${path.sep}`);
const fail = (message) => {
  throw new Error(message);
};

/** The import specifiers of a module, in source order; anything but a static import or re-export fails the build. */
function importsOf(file) {
  const text = readFileSync(file, "utf8");
  let afterImport = false;
  const program = parse(text, {
    ecmaVersion: "latest",
    sourceType: "module",
    onToken({ type }) {
      // Both would name a file at run time, where the bundle lies in another folder.
      if (afterImport && (type.label === "(" || type.label === ".")) fail(`${named(file)}: import() and import.meta have no place in the bundle`);
      afterImport = type.keyword === "import";
    },
  });
  return program.body.filter((node) => node.source).map((node) => node.source.value);
}

/** Where an import of the analyzer leads: a file of the bundle, or a module that stays outside it. */
function resolveImport(specifier, importer) {
  if (specifier.startsWith("node:")) return { path: specifier, external: true };
  if (!/^\.{1,2}\//.test(specifier)) fail(`${named(importer)} imports ${specifier}: the analyzer has no dependency`);
  const file = path.resolve(path.dirname(importer), specifier);
  if (!existsSync(file)) fail(`${named(importer)} imports ${specifier}, which does not exist`);
  if (inside(analyzer, file)) return { path: file, external: false };
  if (inside(build, file) || file === path.join(root, "vendor", "acorn", "acorn.mjs")) {
    // Every external is written as the bundle's own folder, build/, sees it.
    const relative = slashed(path.relative(build, file));
    return { path: relative.startsWith("..") ? relative : `./${relative}`, external: true, file };
  }
  return fail(`${named(importer)} imports ${specifier}, outside build/ and the vendored parser`);
}

/** The bundle's modules in the order the engine evaluates them (depth first, a module after its imports), and its externals as first met. */
function moduleGraph() {
  const modules = [];
  const externals = new Map();
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    if (!file.endsWith(".json")) {
      for (const specifier of importsOf(file)) {
        const target = resolveImport(specifier, file);
        if (target.external) externals.set(target.path, target.file);
        else visit(target.path);
      }
    }
    modules.push(named(file));
  };
  visit(entry);
  return { modules, externals };
}

/** An external that leads back to the analyzer would load its modules beside the bundle, or the bundle inside itself. */
function assertNoWayBack(externals) {
  const seen = new Set();
  const visit = (file, from) => {
    if (seen.has(file) || file.endsWith(".json")) return;
    seen.add(file);
    if (inside(analyzer, file) || file === path.join(build, "analyzer.js"))
      fail(`${named(from)} imports ${named(file)}, and the bundle imports ${named(from)}`);
    if (!inside(build, file)) return;
    const text = readFileSync(file, "utf8");
    const program = parse(text, { ecmaVersion: "latest", sourceType: "module", allowHashBang: true });
    const specifiers = program.body.filter((node) => node.source).map((node) => node.source.value);
    for (const [, specifier] of text.matchAll(/\bimport\(\s*["']([^"']+)["']/g)) specifiers.push(specifier);
    for (const specifier of specifiers) if (specifier.startsWith(".")) visit(path.resolve(path.dirname(file), specifier), file);
  };
  for (const file of externals.values()) if (file) visit(file, file);
}

/** The pinned bundler: it starts `node` from PATH, so this process's own comes first there, uninstrumented and without options. */
function loadBundler() {
  process.env.PATH = `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ""}`;
  delete process.env.NODE_OPTIONS;
  delete process.env.NODE_V8_COVERAGE;
  const esbuild = createRequire(import.meta.url)("esbuild-wasm");
  const pinned = JSON.parse(readFileSync(path.join(REPO, "package.json"), "utf8")).devDependencies["esbuild-wasm"];
  if (esbuild.version !== pinned) fail(`esbuild-wasm ${esbuild.version} is installed and ${pinned} is pinned: run npm ci`);
  return esbuild;
}

async function bundle(esbuild, externals) {
  const result = await esbuild.build({
    entryPoints: [entry],
    absWorkingDir: root,
    bundle: true,
    write: false,
    outfile: path.join(build, "analyzer.js"),
    format: "esm",
    platform: "node",
    // tsc has set the language level: no syntax is lowered, nothing is dropped as unused, no comment claims purity.
    target: "esnext",
    treeShaking: false,
    ignoreAnnotations: true,
    minify: false,
    charset: "utf8",
    legalComments: "none",
    tsconfigRaw: "{}",
    logLevel: "silent",
    // The bundler writes an import where its module's code starts, after modules the engine evaluates later: the engine's
    // own order of the externals goes first.
    banner: {
      js: [
        "// The analyzer in one module, built by scripts/bundle-analyzer.mjs from src/analyzer/ (FIX-160).",
        ...externals.map((specifier) => `import ${JSON.stringify(specifier)};`),
      ].join("\n"),
    },
    plugins: [
      {
        name: "analyzer-imports",
        setup: ({ onResolve }) =>
          onResolve({ filter: /.*/ }, ({ kind, path: specifier, importer }) => {
            if (kind === "entry-point") return { path: entry };
            const { path: target, external } = resolveImport(specifier, importer);
            return { path: target, external };
          }),
      },
    ],
  });
  if (result.warnings.length > 0) fail(result.warnings.map((warning) => warning.text).join("; "));
  if (result.outputFiles.length !== 1) fail(`the bundler wrote ${result.outputFiles.length} files, not one`);
  return result.outputFiles[0].text;
}

const same = (what, actual, expected) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) fail(`${what} differ:\n  bundle:  ${actual.join(", ")}\n  modules: ${expected.join(", ")}`);
};

async function main() {
  rmSync(out, { force: true });
  if (!existsSync(entry)) fail(`${named(entry)} does not exist: run npm run build`);
  const { modules, externals } = moduleGraph();
  assertNoWayBack(externals);
  // The modules import each other in circles. The bundler's `var` reads as undefined where the modules' `const` throws,
  // so the modules must load as they are: then, in the same order, the bundle reads no name before its value.
  const exported = Object.keys(await import(pathToFileURL(entry).href));
  const esbuild = loadBundler();
  let text;
  try {
    text = await bundle(esbuild, [...externals.keys()]);
  } finally {
    await esbuild.stop();
  }
  // The bundler heads each module's code with its path; the entry, the last, only re-exports and has none.
  same(
    "the order of the modules",
    [...text.matchAll(/^\/\/ (\S+\.(?:js|json|mjs))$/gm)].map((match) => match[1]),
    modules.slice(0, -1),
  );
  const temp = `${out}.${process.pid}.tmp.mjs`;
  try {
    writeFileSync(temp, text);
    same("the imports", [...new Set(importsOf(temp))], [...externals.keys()]);
    const declared = parse(text, { ecmaVersion: "latest", sourceType: "module" }).body.flatMap((node) =>
      node.type === "ExportNamedDeclaration" ? node.specifiers.map((item) => item.exported.name) : [],
    );
    same("the exports", declared.sort(), exported.sort());
    renameSync(temp, out);
  } finally {
    rmSync(temp, { force: true });
  }
  // tsc's map of the module this file replaced.
  rmSync(`${out}.map`, { force: true });
  console.log(`${path.basename(out)}: ${modules.length} modules in one, ${externals.size} imports, ${Buffer.byteLength(text)} bytes`);
}

try {
  await main();
} catch (error) {
  console.error(`bundle-analyzer: ${error.message}`);
  process.exitCode = 1;
}
