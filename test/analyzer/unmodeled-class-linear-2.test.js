// The class's rule on the forms that its one reader reads, in a process of its own under the per-file CI deadline
// (CHORE-013); the rule's other forms are unmodeled-class-linear.test.js's.
import { test } from "node:test";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { assertLinear } from "../support/timing.mjs";

const RHINO_LINE = "for each (var kgfix in [1]) {}\n";
const ES2021 = { es: "es2021", scope: "global" };
const flagsOf = (over = {}) => ({ write: false, allow: [], force: false, allowProtected: false, ...over });

test("the class's rule is linear in the forms its one reader reads, on both paths", () => {
  const judgeOnly = (text) => judgeScript(text, { flags: flagsOf(), context: { protected: false }, target: ES2021 });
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
});
