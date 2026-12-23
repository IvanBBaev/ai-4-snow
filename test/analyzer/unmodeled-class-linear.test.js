// Keep the timing suites in a separate test process under the per-file CI deadline.
import { test } from "node:test";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { maskSource } from "../../build/analyzer/fallback.js";
import { partialSpellings, unmodeledScan } from "../../build/analyzer/scan-unmodeled.js";
import { assertLinear } from "../support/timing.mjs";

const RHINO_LINE = "for each (var kgfix in [1]) {}\n";
const ES2021 = { es: "es2021", scope: "global" };
const flagsOf = (over = {}) => ({ write: false, allow: [], force: false, allowProtected: false, ...over });

test("the class's rule is linear in the script, on both paths", () => {
  const judgeOnly = (text) => judgeScript(text, { flags: flagsOf(), context: { protected: false }, target: ES2021 });
  const parsed = [
    ["forms", (n) => "kgfixCount = 0; var o = { ...gs }; with (o) {} Reflect.get(o, 'x');\n".repeat(n)],
    ["joins", (n) => "kgfixCount = 0;\n" + "var t = 'sys_' + A4S.params.k + '_x' + `y${k}`;\n".repeat(n)],
    [
      "data followed through variables",
      (n) => `${Array.from({ length: n }, (_, i) => `var v${i} = v${i + 1};`).join("\n")}\nvar v${n} = { a: 1 };\nvar { a } = v0;`,
    ],
    ["parameters given data", (n) => `function f(p) { return p.KgfixCommit; }\n${"f({ KgfixCommit: 1 });\n".repeat(n)}`],
    ["the global object handed on", (n) => "kgfixRun(this);\n".repeat(n)],
    ["shared names written on parameters", (n) => Array.from({ length: n }, (_, i) => `function f${i}(g) { g.GlideQuery = 1; }`).join("\n")],
  ];
  for (const [what, make] of parsed) assertLinear(judgeOnly, (k) => make(k), [200, 6_400], 8, what);
  // Review round 1: each variable read once by the index and the thrown-value tests, whatever its writes; inside the
  // walk's bound of steps (MAX_DATA_STEPS), where a reading without a memo doubles with each link (review round 2).
  const chains = [
    [
      "sums of sums used as a key",
      (n) => `var v0 = 1;\n${Array.from({ length: n }, (_, i) => `var v${i + 1} = v${i} + v${i};`).join("\n")}\nvar o = {};\no[v${n}] = 1;`,
    ],
    [
      "a thrown variable written twice from the one before",
      (n) => `var t0 = new Error('x');\n${Array.from({ length: n }, (_, i) => `var t${i + 1} = t${i};\nt${i + 1} = t${i};`).join("\n")}\nthrow t${n};`,
    ],
  ];
  for (const [what, make] of chains) assertLinear(judgeOnly, (k) => make(k), [12, 24], 8, `${what}, inside the bound`);
  // The parser takes a few hundred levels of nesting; deeper, only the scan reads the script.
  assertLinear(judgeOnly, (k) => `kgfixCount = 0;\nvar t = ${"('a' + ".repeat(k)}k${")".repeat(k)};`, [12, 384], 8, "nested joins");
  const scanned = [
    ["nested joins", (n) => `var t = ${"('a' + ".repeat(n)}k${")".repeat(n)};`],
    ["nested templates", (n) => `var t = ${"`a${".repeat(n)}k${"}`".repeat(n)};`],
    ["joins in nested calls", (n) => `var t = ${"f('a' + ".repeat(n)}k${")".repeat(n)};`],
    ["joins in nested parentheses", (n) => `var t = ${"(".repeat(n)}${Array.from({ length: n }, () => "('a' + x)").join(", ")}${")".repeat(n)};`],
    ["a long chain", (n) => `var t = ${Array.from({ length: n }, (_, i) => `'a' + f(x${i})`).join(" + ")};`],
    ["calls on a variable written often", (n) => `var f;\n${"f = kgfixLib.a;\n".repeat(n)}${"f.call(gs);\n".repeat(n)}`],
    ["callbacks given a this", (n) => "[1].forEach(function (x) { return x; }, gs);\n".repeat(n)],
    ["objects of unseen constructors written by keys", (n) => Array.from({ length: n }, (_, i) => `var o${i} = new kgfixLib.C();\no${i}[k] = 1;`).join("\n")],
    ["choices of unseen code run with a this", (n) => "(c ? kgfixLib.a : kgfixLib.b).call(gs);\n".repeat(n)],
    [
      "switch names as keys and in variables",
      (n) => `var kgfixK = 'setCurrentApplicationId';\n${"kgfixLib.run({ a: kgfixK, setCurrentApplicationId: 1 }, [kgfixK]);\n".repeat(n)}`,
    ],
  ];
  for (const [what, make] of scanned) assertLinear(judgeOnly, (k) => `${RHINO_LINE}kgfixCount = 0;\n${make(k)}`, [200, 6_400], 8, `${what}, on the scan`);
  // Review round 2: character codes with a last argument that is no number, which a pattern with a repeated, ambiguous
  // group tries every split of; the scan's reader splits the arguments once.
  const codes = (n) => `var kgfixA = [String.fromCharCode(${"115, ".repeat(n)}kgfixX)];\nkgfixLib.run(gs, kgfixA);`;
  assertLinear(judgeOnly, (k) => `${RHINO_LINE}${codes(k)}`, [12, 24], 8, "character codes with a last argument that is no number, on the scan");
  assertLinear(judgeOnly, (k) => `${RHINO_LINE}${codes(k)}`, [200, 6_400], 8, "character codes, on the scan");
  // Review round 3: a chain spaced after its dots, each name of which a pattern guarded by one character alone started at.
  assertLinear(judgeOnly, (k) => `${RHINO_LINE}var t = kgfixA${". b".repeat(k)};`, [500, 8_000], 8, "a chain spaced after its dots, on the scan");
  assertLinear(judgeOnly, (k) => `${RHINO_LINE}kgfixA${". b".repeat(k)}.call(gs);`, [500, 8_000], 8, "a spaced chain run with another this, on the scan");
  // Review round 4: a chain of choices, whose every branch the container reader started a read at, each to the chain's
  // end; it reads each choice once, from its head.
  const choices = (n) => Array.from({ length: n }, (_, i) => `x === ${i} ? 'a${i}' : `).join("");
  assertLinear(judgeOnly, (k) => `${RHINO_LINE}var t = ${choices(k)}'z';`, [250, 4_000], 8, "a chain of choices, on the scan");
  assertLinear(judgeOnly, (k) => `${RHINO_LINE}var t = [${choices(k)}'z'];`, [250, 4_000], 8, "a chain of choices in an array, on the scan");
  // Review round 4: the own-text reader, each name and each node read once (inside the walk's bound of steps too).
  const own = [
    [
      "a decoder of a choice of the variable before, twice",
      (n) =>
        `var v0 = 'a';\n${Array.from({ length: n }, (_, i) => `var v${i + 1} = kgfixC ? v${i} : v${i};`).join("\n")}\nkgfixLib.run([gs.base64Decode(v${n})], gs);`,
    ],
    ["decoders of callbacks' elements", (n) => "kgfixLib.run(['c2V0'].map(function (p) {\n  return [gs.base64Decode(p)];\n}), gs);\n".repeat(n)],
    [
      "a container filled and handed often, then decoded",
      (n) => `var kgfixP = ['a'];\n${"kgfixP.push('b');\ngs.info(kgfixP);\n".repeat(n)}kgfixLib.run([gs.base64Decode(kgfixP.join(''))], gs);`,
    ],
    [
      "decoders of joins of many names",
      (n) =>
        `${Array.from({ length: n }, (_, i) => `var p${i} = 'a';`).join("\n")}\nkgfixLib.run([gs.base64Decode(${Array.from({ length: n }, (_, i) => `p${i}`).join(" + ")})], gs);`,
    ],
  ];
  for (const [what, make] of own) {
    assertLinear(judgeOnly, (k) => make(k), [12, 24], 8, `${what}, inside the bound`);
    assertLinear(judgeOnly, (k) => make(k), [100, 1_600], 8, what);
    assertLinear(judgeOnly, (k) => `${RHINO_LINE}${make(k)}`, [100, 1_600], 8, `${what}, on the scan`);
  }
  // Review round 7's NIT (round 8): a long identifier, which the parameter lists' arrow pattern and the binding reader's
  // key pattern started a match at each character of; anchored at a word's start, each is linear. Timed on FIX-152's
  // scan alone: main's fallback scan has a twin of its own (an unanchored arrow-parameter pattern, an E17 known issue).
  const scanOnly = (text) => {
    const masked = maskSource(text);
    const none = () => undefined;
    unmodeledScan({ masked, classesOf: none, unlisted: () => false, ownFunctions: new Set(), assigned: none, assignedAt: none, raw: false });
    partialSpellings(masked);
  };
  assertLinear(scanOnly, (k) => `var ${"a".repeat(k)} = 1;\nkgfixLib.run([${"a".repeat(k)}], gs);`, [5_000, 40_000], 4, "a long identifier, FIX-152's scan");
  // Review round 4's audit: one white-space run (a comment, masked) between a function's keyword and its parameters,
  // which the own-text reader's pattern of a declared function split two ways around a generator's optional `*`.
  assertLinear(
    judgeOnly,
    (k) => `${RHINO_LINE}var kgfixF = function /*${" ".repeat(k)}*/ (p) {\n  return p;\n};\nkgfixLib.run([gs.base64Decode(kgfixX + 'a')], gs);`,
    [1_000, 64_000],
    4,
    "a long comment after a function's keyword, on the scan",
  );
  // Review round 2's audit: one white-space run (a comment, masked) before a prototype write's operator, split one way.
  assertLinear(
    judgeOnly,
    (k) => `${RHINO_LINE}var kgfixK = function () {};\nkgfixK.prototype /*${" ".repeat(k)}*/ ;`,
    [1_000, 32_000],
    8,
    "a long comment after a prototype, on the scan",
  );
});
