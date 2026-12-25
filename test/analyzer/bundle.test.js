// FIX-160: the CLI loads the analyzer from one module, build/analyzer.js, which scripts/bundle-analyzer.mjs makes of
// build/analyzer/. The other tests import those modules, so this file proves that the bundle is made of them, is the
// only analyzer the CLI loads and gives the same verdicts, and that the build fails rather than leave another one.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, cpSync, existsSync, openSync, readFileSync, readSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as bundle from "../../build/analyzer.js";
import * as modules from "../../build/analyzer/entry.js";
import { POLICY_RULES } from "../../build/analyzer/policy/prerun.js";
import { RULE_CATALOG } from "../../build/analyzer/verdict.js";
import { openSchema } from "../../build/knowledge/schema.js";
import { writeKnowledge } from "../../build/knowledge/store.js";
import { BUNDLE, lineCounts } from "../../scripts/coverage-lines.mjs";
import { plausible } from "../support/knowledge.mjs";
import { loadedFiles, specifiersOf } from "../support/loaded-files.mjs";
import { UNDER_COVERAGE, uninstrumentedEnv } from "../support/timing.mjs";
import { closeBeforeCleanup, tempDir } from "../support/tmp.mjs";
import { compareVerdicts, ownWay, ruleScripts, verdictCorpus, verdictKnowledge } from "../support/verdict-compare.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const built = path.join(root, "build", "analyzer.js");
const named = (file) => path.relative(root, file).split(path.sep).join("/");
const bundleAnalyzer = (args, env = {}) =>
  spawnSync(process.execPath, [path.join(root, "scripts", "bundle-analyzer.mjs"), ...args], { encoding: "utf8", env: { ...uninstrumentedEnv(), ...env } });

let knowledge;
before(() => {
  const home = tempDir("ai4snow-bundle-kb-");
  const meta = writeKnowledge("mini", "example.service-now.com", plausible(verdictKnowledge()), 1, home);
  knowledge = { schema: openSchema("mini", home), build: meta.buildId };
  closeBeforeCleanup(() => knowledge.schema.close());
});

test("another build of the same modules gives the same bytes, whatever the environment, so build/analyzer.js is made of the modules beside it", () => {
  const out = path.join(tempDir("ai4snow-bundle-"), "again.js");
  // No `node` on PATH but this one, options for node, and another bundler's binary: none of them reaches the bundler.
  const result = bundleAnalyzer(["--out", out], { PATH: "", NODE_OPTIONS: "--no-warnings", ESBUILD_BINARY_PATH: path.join(root, "no-such-binary") });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(readFileSync(out).equals(readFileSync(built)), "build/analyzer.js is another bundle: run npm run build");
});

test("the CLI loads the analyzer's bundle and none of its modules; the bundle imports only what it shares with the CLI, and the parser", () => {
  const files = loadedFiles(path.join(root, "build", "bin.js")).map(named);
  assert.ok(files.includes("build/analyzer.js"));
  assert.deepEqual(
    files.filter((file) => file.startsWith("build/analyzer/")),
    ["build/analyzer/attempts.js"],
    "attempts.js is the CLI's count of blocked runs, no analysis",
  );
  // Shared, not copied: a verdict's record of the instance text it quotes (untrusted.js) must reach the CLI's own copy.
  assert.deepEqual([...new Set(specifiersOf(built).specifiers)].sort(), [
    "../vendor/acorn/acorn.mjs",
    "./mask/names.js",
    "./mask/query-operators.js",
    "./never/index.js",
    "./reason.js",
    "./redact.js",
    "./rollback-text.js",
    "./untrusted.js",
  ]);
  assert.doesNotMatch(readFileSync(built, "utf8"), /import\.meta|\brequire\(|sourceMappingURL/);
  assert.deepEqual(Object.keys(bundle).sort(), Object.keys(modules).sort());
});

/** The rules no compared script can show, each with the reason. A rule that a script can show has no place here. */
const NOT_COMPARED = {};

test("the bundle's verdicts are the modules': every finding of the negative corpus, the fixtures and the goldens, whole and cut, in each way a run asks, and every rule", (t) => {
  // Every script is judged once in its own way and once in one other, taken in turn; FIX-160's Outcome has the full comparison.
  // Under coverage one script in four, whole and cut: the test legs hold them all (FIX-151).
  const scripts = verdictCorpus().filter((_, i) => !UNDER_COVERAGE || i % 8 < 2);
  let turn = 0;
  const pick = (how, index, count, script) => {
    if (index === 0) turn++;
    return how === ownWay(script) || index === 1 + (turn % (count - 1));
  };
  const seen = compareVerdicts(modules.judgeScript, bundle.judgeScript, scripts, { knowledge, pick });
  const each = compareVerdicts(modules.judgeScript, bundle.judgeScript, ruleScripts(), { knowledge });
  t.diagnostic(
    `${seen.scripts} scripts, ${seen.judgements} judgements, ${seen.unparsed} by the text scan, ${seen.rules.size} rules, ${JSON.stringify(seen.decisions)}; ` +
      `${each.scripts} scripts of single rules, ${each.judgements} judgements, ${each.warned} with the instance-text warning`,
  );
  assert.ok(seen.scripts > (UNDER_COVERAGE ? 200 : 900) && seen.judgements >= 1.9 * seen.scripts, "the corpus is there");
  assert.ok(seen.unparsed > (UNDER_COVERAGE ? 75 : 300) && seen.rules.size > 50, "it reaches the text scan and most rules");
  for (const decision of ["pass", "warn", "block"]) assert.ok(seen.decisions[decision] > (UNDER_COVERAGE ? 5 : 50), decision);
  assert.ok(each.warned > 0, "a finding quotes the planted choice label, and the CLI's warning on it is compared");
  // The rules are complete only over the whole corpus.
  if (UNDER_COVERAGE) return;
  const shown = new Set([...seen.rules, ...each.rules]);
  const rules = new Set([...RULE_CATALOG.keys(), ...POLICY_RULES.map((rule) => rule.id)]);
  assert.deepEqual(
    [...rules].filter((rule) => !shown.has(rule) && !(rule in NOT_COMPARED)),
    [],
    "no compared script gives a finding of these rules, so the bundle is not proven equal for them. For each, add a fixture that shows it, " +
      "test/analyzer/fixtures/<RULE>/pos-<what>.js (test/analyzer/kb-mini/<RULE>/ when it needs the knowledge), or a script under its name in " +
      "RULE_SCRIPTS of test/support/verdict-compare.mjs (a rule that needs other flags needs its way in judgements() there too); only a rule no script can show goes into NOT_COMPARED here, with the reason",
  );
  assert.deepEqual(
    Object.keys(NOT_COMPARED).filter((rule) => shown.has(rule) || !rules.has(rule)),
    [],
    "these are shown or gone: take them out of NOT_COMPARED",
  );
});

test("the comparison catches a changed action of a finding the policy adds, and a bundle that no longer records the instance's text it quotes", async () => {
  const text = readFileSync(built, "utf8");
  const folder = tempDir("ai4snow-bundle-changed-");
  // The changed bundles share the real build's modules, as the bundle does.
  const near = (code) =>
    code.replaceAll('"./', `"${new URL("./", pathToFileURL(built)).href}`).replaceAll('"../vendor/', `"${pathToFileURL(root).href}/vendor/`);
  for (const [name, from, to, message] of [
    ["same", "", "", null],
    // The policy decides an X finding's action whatever its rule gave it, so the change is made there.
    [
      "action",
      'if (!approved.has(key)) {\n      f.action = "block";',
      'if (!approved.has(key)) {\n      f.action = f.rule === "WRITE-UNVERIFIED-FILTER" ? "warn" : "block";',
      /WRITE-UNVERIFIED-FILTER's script, knowledge/,
    ],
    ["quote", /\n(\s+)quoteInstance\(/, "\n$1((..._) => {})(", /KB-CHOICE-VALUE's script, knowledge/],
  ]) {
    const changed = text.replace(from, to);
    assert.equal(changed === text, message === null, `${name}: the place to change is there`);
    const file = path.join(folder, `${name}.mjs`);
    writeFileSync(file, near(changed));
    const { judgeScript } = await import(pathToFileURL(file).href);
    const compare = () => compareVerdicts(modules.judgeScript, judgeScript, ruleScripts(), { knowledge });
    if (message) assert.throws(compare, message);
    else compare();
  }
});

test("the comparison fails on one changed word of one finding", () => {
  const changed = (...args) => {
    const verdict = modules.judgeScript(...args);
    for (const finding of verdict.findings) finding.message = finding.message.replace("every record", "each record");
    return verdict;
  };
  const scripts = [{ name: "bulk", text: "var gr = new GlideRecord('incident');\ngr.deleteMultiple();\n", options: {} }];
  assert.throws(() => compareVerdicts(modules.judgeScript, changed, scripts), /bulk, read/);
});

test("a script nested past the engine's stack is blocked by the bundle too", () => {
  const options = { flags: { write: false, allow: [], force: false, allowProtected: false }, context: { protected: false } };
  for (const script of [`var a = 1${" + 1".repeat(50_000)};`, `${"if (a) {".repeat(20_000)}${"}".repeat(20_000)}`]) {
    assert.equal(bundle.judgeScript(script, options).decision, "block");
  }
});

let copy;
/** A copy of the build, one for the tests below, with a bundle an earlier build left. */
function staleCopy() {
  if (!copy) {
    copy = tempDir("ai4snow-bundle-planted-");
    const filter = (from) => !/\.(map|d\.ts)$/.test(from);
    for (const entry of ["build", "vendor", "package.json"]) cpSync(path.join(root, entry), path.join(copy, entry), { recursive: true, filter });
  }
  writeFileSync(path.join(copy, "build", "analyzer.js"), "// an older bundle\n");
  return copy;
}

/** Bundles the copy with `file` ending in `line`, then takes the line out again. */
function bundlePlanted(file, line) {
  const target = path.join(staleCopy(), "build", ...file.split("/"));
  const text = readFileSync(target, "utf8");
  writeFileSync(target, `${text}\n${line}\n`);
  try {
    return bundleAnalyzer(["--root", copy]);
  } finally {
    writeFileSync(target, text);
  }
}

for (const [what, file, line, message] of [
  ["a package", "analyzer/suggest.js", 'import "left-pad";', /imports left-pad: the analyzer has no dependency/],
  ["a file that is not there", "analyzer/suggest.js", 'import "./gone.js";', /imports \.\/gone\.js, which does not exist/],
  ["a file outside the build", "analyzer/suggest.js", 'import "../../package.json" with { type: "json" };', /outside build\/ and the vendored parser/],
  ["a module loaded at run time", "analyzer/suggest.js", 'export const late = () => import("./group.js");', /import\(\) and import\.meta have no place/],
  ["a file named by import.meta", "analyzer/suggest.js", "export const here = import.meta.url;", /import\(\) and import\.meta have no place/],
  ["a shared module that imports the analyzer back", "reason.js", 'import "./analyzer/suggest.js";', /the bundle imports build\/reason\.js/],
  // values.js and helper-alias.js import each other, and helper-alias.js runs first.
  [
    "a circular import read before its value",
    "analyzer/helper-alias.js",
    'import { MAX_UNION as early } from "./values.js";\nexport const doubled = early * 2;',
    /before initialization/,
  ],
]) {
  test(`the build fails on ${what} and leaves no bundle, so the CLI does not start on an older one`, () => {
    const result = bundlePlanted(file, line);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, message);
    assert.equal(existsSync(path.join(copy, "build", "analyzer.js")), false, "no bundle");
    assert.deepEqual(
      readdirSync(path.join(copy, "build")).filter((name) => name.includes(".tmp")),
      [],
    );
  });
}

test("without its bundle the CLI fails and judges nothing: the modules beside it are no fallback", () => {
  staleCopy();
  const script = path.join(copy, "script.js");
  writeFileSync(script, "return 1;\n");
  const check = () =>
    spawnSync(process.execPath, [path.join(copy, "build", "bin.js"), "check", script], {
      encoding: "utf8",
      env: { ...uninstrumentedEnv(), AI4SNOW_HOME: path.join(copy, "home") },
    });
  assert.equal(bundleAnalyzer(["--root", copy]).status, 0);
  assert.equal(check().status, 0, "with it the copy runs");
  assert.equal(bundlePlanted("analyzer/entry.js", 'import "left-pad";').status, 1);
  const { status, stdout } = check();
  assert.equal(status, 70);
  assert.match(JSON.parse(stdout).message, /analyzer\.js/);
});

test("the bundler is pinned exactly, is the one package it brings, has no install script and no native binary (OD-77, E17-Q8)", () => {
  const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  const lock = JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8")).packages;
  assert.deepEqual(Object.keys(pkg.dependencies ?? {}), []);
  assert.match(pkg.devDependencies["esbuild-wasm"], /^\d+\.\d+\.\d+$/);
  const locked = lock["node_modules/esbuild-wasm"];
  assert.equal(locked.version, pkg.devDependencies["esbuild-wasm"]);
  assert.match(locked.integrity, /^sha512-/);
  for (const field of ["dependencies", "optionalDependencies", "peerDependencies", "hasInstallScript", "os", "cpu"])
    assert.equal(locked[field], undefined, field);
  const folder = path.join(root, "node_modules", "esbuild-wasm");
  const installed = JSON.parse(readFileSync(path.join(folder, "package.json"), "utf8"));
  assert.equal(installed.scripts, undefined);
  // ELF, Mach-O (thin and fat, either byte order) and Windows executables, by their first bytes.
  const native = /^(7f454c46|feedfac[ef]|c[ef]faedfe|cafebabe|bebafeca|4d5a)/;
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true }).filter((item) => item.isFile())) {
    const head = Buffer.alloc(4);
    const fd = openSync(path.join(entry.parentPath, entry.name), "r");
    readSync(fd, head, 0, 4, 0);
    closeSync(fd);
    assert.doesNotMatch(head.toString("hex"), native, entry.name);
    assert.doesNotMatch(entry.name, /\.(node|exe|dll|so|dylib)$/);
  }
});

test("the coverage gate counts the analyzer's modules and not its bundle, which a test must still load", () => {
  const record = (file, lines) => `SF:${file}\n${lines.map((hits, i) => `DA:${i + 1},${hits}\n`).join("")}end_of_record\n`;
  const lcov = record("build/analyzer/walk.js", [1, 0, 0, 0]) + record(path.join(root, BUNDLE), [1, 1, 1, 1]) + record("build/cli.js", [1, 1]);
  const { covered, total, unloaded } = lineCounts(lcov, ["build/analyzer/walk.js", BUNDLE, "build/cli.js", "build/page.js"], root);
  assert.deepEqual(total, { found: 6, hit: 3 });
  assert.deepEqual([...covered.keys()], ["src/analyzer/walk.ts", "src/cli.ts"]);
  assert.deepEqual(unloaded, ["src/page.ts"]);
  assert.deepEqual(lineCounts("", [BUNDLE], root).unloaded, ["src/analyzer.ts"]);
  assert.equal(named(built), BUNDLE);
});
