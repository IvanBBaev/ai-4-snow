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
  // Review round 6: the one reader, each node, list, object and binding read once, each graph's bits and texts once
  // for all its questions; a chain of variables past the reader's bound too (inside it, on the walk).
  const reader = [
    [
      "lists iterated into sums in containers",
      (n) =>
        Array.from(
          { length: n },
          (_, i) =>
            `var p${i} = ['a${i}', 'b'];\nvar e${i} = '';\nfor (var q${i} of Array.from(p${i}).values()) e${i} += q${i};\nkgfixLib.run({ m: e${i} }, gs);`,
        ).join("\n"),
    ],
    ["one list pushed often, joined", (n) => `var kgfixP = [];\n${"kgfixP.push('a');\n".repeat(n)}kgfixLib.run({ m: kgfixP.join('') }, gs);`],
    [
      "a chain of loop sums, each the one before concat an element",
      (n) =>
        `var kgfixP = ['a', 'b'];\nvar e0 = '';\n${Array.from({ length: n }, (_, i) => `var e${i + 1} = '';\nfor (var q${i} of kgfixP) e${i + 1} = e${i}.concat(q${i});`).join("\n")}\nkgfixLib.run({ m: e${n} }, gs);`,
    ],
    [
      "an object's keys iterated",
      (n) =>
        `var kgfixO = { ${Array.from({ length: n }, (_, i) => `k${i}: ${i}`).join(", ")} };\nvar e = '';\nObject.keys(kgfixO).forEach(function (k) {\n  e += k;\n});\nkgfixLib.run({ m: e }, gs);`,
    ],
    [
      "nested callbacks",
      (n) => "kgfixLib.run({ m: ['a'].map(function (q) {\n  return [q].map(function (r) {\n    return r;\n  }).join('');\n}).join('') }, gs);\n".repeat(n),
    ],
    [
      "reduce sums decoded",
      (n) =>
        Array.from(
          { length: n },
          (_, i) => `var e${i} = ['YQ==', 'Yg=='].reduce(function (a, q) {\n  return a + q;\n}, '');\nkgfixLib.run({ m: gs.base64Decode(e${i}) }, gs);`,
        ).join("\n"),
    ],
    [
      "reads of one grown text, each a slice joined",
      (n) =>
        `var big = '';\n${Array.from({ length: n }, (_, i) => `big += 'a${i}';`).join("\n")}\n${Array.from({ length: n }, (_, i) => `var t${i} = big.slice(${i % 7}) + 'y';`).join("\n")}\nkgfixLib.run({ m: t0 }, gs);`,
    ],
    [
      "decodings of one grown text",
      (n) =>
        `var big = '';\n${Array.from({ length: n }, (_, i) => `big += 'a${i}';`).join("\n")}\n${Array.from({ length: n }, (_, i) => `var t${i} = gs.base64Decode(big + '${i}');`).join("\n")}\nkgfixLib.run({ m: t0 }, gs);`,
    ],
    [
      "choices joined in order, then decoded",
      (n) =>
        `kgfixCount = 0;\nvar v0 = 'a';\n${Array.from({ length: n }, (_, i) => `var v${i + 1} = k ? v${i} : 'b';\nkgfixLib.log(v${i + 1} + 'x');`).join("\n")}\nvar w = gs.base64Decode(v${n}) + 'y';`,
    ],
  ];
  reader.push(
    [
      "literals split and joined into containers",
      (n) => Array.from({ length: n }, (_, i) => `var p${i} = 'a${i},b'.split(',');\nkgfixLib.run({ m: p${i}.join('') }, gs);`).join("\n"),
    ],
    ["choices nested in their branches, decoded", (n) => `kgfixLib.run([gs.base64Decode(${"x ? ".repeat(n)}'a'${" : 'b'".repeat(n)})], gs);`],
    [
      "lists chosen by a test, joined into containers",
      (n) => Array.from({ length: n }, (_, i) => `var p${i} = k ? ['a${i}', 'b'] : [];\nkgfixLib.run({ m: p${i}.join('') }, gs);`).join("\n"),
    ],
    [
      "a chain of splits and joins",
      (n) =>
        `var e0 = 'a,b';\n${Array.from({ length: n }, (_, i) => `var e${i + 1} = (e${i} + ',c').split(',').join('-');`).join("\n")}\nkgfixLib.run({ m: e${n} }, gs);`,
    ],
  );
  // Review round 7 (round 8): the reader's new forms, each read once: the script's own functions called often (their
  // calls read once for each parameter), a prototype's method, members written and lists filled, a generator's yields,
  // nulls in joins, a text method's characters, a run-time list's elements on the scan.
  reader.push(
    ["an own function called often with literals", (n) => `function kgfixF(p) {\n  return p + 'x';\n}\n${"kgfixLib.run({ m: kgfixF('a') }, gs);\n".repeat(n)}`],
    [
      "a prototype's method called often",
      (n) => `String.prototype.kgfixM = function () {\n  return 'x';\n};\n${"kgfixLib.run({ m: 'a'.kgfixM() }, gs);\n".repeat(n)}`,
    ],
    [
      "one object's members written often",
      (n) =>
        `var kgfixO = {};\n${Array.from({ length: n }, (_, i) => `kgfixO.m${i} = 'a${i}' + kgfixO.m${i ? i - 1 : 0};`).join("\n")}\nkgfixLib.run(kgfixO, gs);`,
    ],
    [
      "a generator's yields joined often",
      (n) => `function* kgfixG() {\n  yield 'a';\n  yield 'b';\n}\n${"kgfixLib.run({ m: [...kgfixG()].join('') }, gs);\n".repeat(n)}`,
    ],
    ["nulls in joined lists", (n) => "kgfixLib.run({ m: ['a', null, 'b', undefined].join('') }, gs);\n".repeat(n)],
    [
      "parts of one grown text, bound by their characters",
      (n) =>
        `var big = '';\n${Array.from({ length: n }, (_, i) => `big += 'a${i}';`).join("\n")}\n${Array.from({ length: n }, (_, i) => `var t${i} = big.substring(0, kgfixLib.n${i}()) + 'y';`).join("\n")}\nkgfixLib.run({ m: t0 }, gs);`,
    ],
    [
      "run-time lists summed in loops",
      (n) =>
        Array.from(
          { length: n },
          (_, i) => `var p${i} = [A4S.params.k${i}, 'tion'];\nvar e${i} = '';\nfor (var q${i} of p${i}) e${i} += q${i};\nkgfixLib.run({ m: e${i} }, gs);`,
        ).join("\n"),
    ],
  );
  // Review round 8's defaults (round 9): lists kept in one object and read through it, lists handed to one own
  // function, a generator's steps kept and read, a generator driven often.
  reader.push(
    [
      "lists kept in one object, read through it",
      (n) =>
        `${Array.from({ length: n }, (_, i) => `var kgfixL${i} = ['a${i}', 'b'];`).join("\n")}\nvar kgfixO = { ${Array.from({ length: n }, (_, i) => `l${i}: kgfixL${i}`).join(", ")} };\n${Array.from({ length: n }, (_, i) => `kgfixLib.run({ m: kgfixO.l${i}.join('') }, gs);`).join("\n")}`,
    ],
    [
      "lists handed to one own function",
      (n) =>
        `function kgfixJ(kgfixP) {\n  return kgfixP.join('');\n}\n${Array.from({ length: n }, (_, i) => `var kgfixL${i} = ['a${i}', 'b'];\nkgfixLib.run({ m: kgfixJ(kgfixL${i}) }, gs);`).join("\n")}`,
    ],
    [
      "a generator's steps kept and read",
      (n) =>
        `function* kgfixG() {\n  yield 'a';\n}\n${Array.from({ length: n }, (_, i) => `var kgfixR${i} = kgfixG().next();\nkgfixLib.run({ m: kgfixR${i}.value }, gs);`).join("\n")}`,
    ],
    [
      "a generator driven often",
      (n) =>
        `function* kgfixG() {\n  var kgfixV = yield 1;\n  yield kgfixV;\n}\n${Array.from({ length: n }, (_, i) => `var kgfixI${i} = kgfixG();\nkgfixI${i}.next();\nkgfixLib.run({ m: kgfixI${i}.next('a${i}').value }, gs);`).join("\n")}`,
    ],
  );
  for (const [what, make] of reader) {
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
