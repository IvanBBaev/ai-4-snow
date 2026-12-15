// The analyzer's test corpora (reviews/07 §10.1, §10.4), shared by the quality gates
// (test/analyzer/fixtures.test.js) and the mutation recall (scripts/analyzer-mutate.mjs).
//
// - Rule fixtures: test/analyzer/fixtures/<RULE>/{pos-*,neg-*}.js with inline expectations
//   (format in test/analyzer/fixtures.test.js).
// - Negative corpus: read-only scripts that must never be blocked. ai-4-snow's own server
//   scripts, the `js` examples of skills/ai-4-snow/SKILL.md and the synthetic "typical agent queries"
//   in test/analyzer/corpus/.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { RULE_CATALOG } from "../../build/analyzer/verdict.js";
import { SAMPLE_BODY, discoveryScripts } from "./server-scripts.mjs";

const ROOT = new URL("../../", import.meta.url);
const CORPUS = new URL("test/analyzer/corpus/", ROOT);
const FIXTURES = new URL("test/analyzer/fixtures/", ROOT);
/** The knowledge-backed rule fixtures (B-315): same format, judged against test/analyzer/kb-mini/extracted.json. */
export const KB_FIXTURES = new URL("test/analyzer/kb-mini/", ROOT);
/** Analyzer options a fixture may set; `frame` judges it as a script inside a story frame (B-967), `write` as a run in write mode (FIX-123). */
const OPTIONS = new Set(["rollback", "raw", "frame", "write"]);

/** The rule fixture folders, by rule ID. */
export function fixtureFolders(root = FIXTURES) {
  return readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

/** The fixture scripts of one rule folder. */
export function fixtureFiles(rule, root = FIXTURES) {
  return readdirSync(new URL(`${rule}/`, root))
    .filter((f) => f.endsWith(".js"))
    .sort();
}

/**
 * Reads a fixture: its text, the expected findings as `RULE@line`, the analyzer options
 * from its header, and whether it says `// expect-none`.
 */
export function readFixture(rule, file, root = FIXTURES) {
  const text = readFileSync(new URL(`${rule}/${file}`, root), "utf8");
  const expected = [];
  const options = {};
  text.split("\n").forEach((line, index) => {
    const at = `${rule}/${file}:${index + 1}`;
    const expect = /^\s*\/\/ expect: (.+)$/.exec(line);
    if (expect) {
      for (const item of expect[1].trim().split(/\s+/)) {
        const m = /^([A-Z][A-Z0-9-]+)@\+(\d+)$/.exec(item);
        assert.ok(m, `${at}: bad expectation ${item}`);
        assert.ok(RULE_CATALOG.has(m[1]), `${at}: unknown rule ${m[1]}`);
        expected.push(`${m[1]}@${index + 1 + Number(m[2])}`);
      }
    }
    const target = /^\s*\/\/ target: (\S+)(?: (\S+))?\s*$/.exec(line);
    if (target) {
      assert.ok(target[1] === "es5" || target[1] === "es2021", `${at}: unknown target ${target[1]}`);
      assert.ok(target[2] === undefined || target[2] === "global" || target[2] === "scoped", `${at}: the scope is global or scoped`);
      options.es = target[1];
      if (target[2] === "scoped") options.scoped = true;
    }
    const opts = /^\s*\/\/ options: (.+)$/.exec(line);
    if (opts) {
      for (const name of opts[1].trim().split(/\s+/)) {
        assert.ok(OPTIONS.has(name), `${at}: unknown option ${name}`);
        options[name] = true;
      }
    }
  });
  return { text, expected, options, none: /^\s*\/\/ expect-none\s*$/m.test(text) };
}

/** The fenced `js` blocks of a Markdown text. */
export function jsBlocks(markdown) {
  return [...markdown.matchAll(/^```(?:js|javascript)\n([\s\S]*?)^```$/gm)].map((m) => m[1]);
}

/** Every negative-corpus script as `{ name, text }`, in a stable order. */
export function negativeCorpus() {
  const scripts = [{ name: "own/wrapper-sample", text: SAMPLE_BODY }];
  // As a discover writes them, without the trailer it adds: a script with such a line is refused (B-020).
  for (const [name, text] of Object.entries(discoveryScripts(undefined, { trailer: false }))) scripts.push({ name: `own/${name}`, text });
  jsBlocks(readFileSync(new URL("skills/ai-4-snow/SKILL.md", ROOT), "utf8")).forEach((text, i) => scripts.push({ name: `skill/example-${i + 1}`, text }));
  for (const file of readdirSync(CORPUS)
    .filter((f) => f.endsWith(".js"))
    .sort()) {
    scripts.push({ name: `agent/${file}`, text: readFileSync(new URL(file, CORPUS), "utf8") });
  }
  return scripts;
}
