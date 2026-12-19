// Keep the timing suites in a separate test process under the per-file CI deadline.
import { test } from "node:test";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { assertLinear } from "../support/timing.mjs";

const RHINO_LINE = "for each (var kgfix in [1]) {}\n";
const ES2021 = { es: "es2021", scope: "global" };
const flagsOf = (over = {}) => ({ write: false, allow: [], force: false, allowProtected: false, ...over });

// FIX-292: the predicate of a run-time reach reads each node once (classes of objects unified, one walk over the
// edges), and its readings each value once: aliases filled, own functions handing a value on, replacements folded with
// a hole, callbacks' list parameters, a function's `arguments` and `this` given by `.call`, on both paths.
test("FIX-292's readings are linear in the script, on both paths", () => {
  const judgeOnly = (text) => judgeScript(text, { flags: flagsOf(), context: { protected: false }, target: ES2021 });
  const shapes = [
    [
      "a chain of aliases of one list, each filled",
      (n) =>
        `var l0 = ['a'];\n${Array.from({ length: n }, (_, i) => `var l${i + 1} = l${i};\nl${i + 1}.push('b');`).join("\n")}\nkgfixLib.run({ m: l0.join('') }, gs);`,
    ],
    [
      "own functions handing a value on",
      (n) =>
        `${Array.from({ length: n }, (_, i) => `function f${i}(x) {\n  return f${i + 1}(x);\n}`).join("\n")}\nfunction f${n}(x) {\n  return x + 'a';\n}\nkgfixLib.run({ m: f0('b') }, gs);`,
    ],
    [
      "replacements a callback fills",
      (n) =>
        Array.from(
          { length: n },
          (_, i) => `var t${i} = 'a{x}b'.replace('{x}', function () {\n  return A4S.params.k${i};\n});\nkgfixLib.run({ m: t${i} }, gs);`,
        ).join("\n"),
    ],
    [
      "replacements run by .call that a callback fills",
      (n) =>
        Array.from(
          { length: n },
          (_, i) => `var t${i} = String.prototype.replace.call('a{x}b', '{x}', function () {\n  return A4S.params.k${i};\n});\nkgfixLib.run({ m: t${i} }, gs);`,
        ).join("\n"),
    ],
    [
      "callbacks filling their lists",
      (n) =>
        Array.from(
          { length: n },
          (_, i) => `var l${i} = ['a'];\nl${i}.forEach(function (v, j, a) {\n  a.push('b');\n});\nkgfixLib.run({ m: l${i}.join('') }, gs);`,
        ).join("\n"),
    ],
    [
      "functions run on an object by .call, reading arguments",
      (n) =>
        Array.from(
          { length: n },
          (_, i) => `function g${i}() {\n  return this.m + arguments[0];\n}\nkgfixLib.run({ m: g${i}.call({ m: 'a' }, 'b') }, gs);`,
        ).join("\n"),
    ],
    [
      "members kept by other variables, filled there",
      (n) =>
        Array.from({ length: n }, (_, i) => `var c${i} = { f: [] };\nvar d${i} = c${i}.f;\nd${i}.push('a');\nkgfixLib.run({ m: c${i}.f.join('') }, gs);`).join(
          "\n",
        ),
    ],
  ];
  for (const [what, make] of shapes) {
    assertLinear(judgeOnly, (k) => make(k), [12, 24], 8, `${what}, inside the bound`);
    assertLinear(judgeOnly, (k) => make(k), [100, 1_600], 8, what);
    assertLinear(judgeOnly, (k) => `${RHINO_LINE}${make(k)}`, [100, 1_600], 8, `${what}, on the scan`);
  }
});

// FIX-292, review round 1's finding 7: one call's many arguments join once, a nested replacement's callbacks are each
// read once, a list's numbers are read once per list, and a function's throws once per function, on both paths. Each
// script holds a value the predicate answers for (`this` given by `.call`), so that the predicate is built.
test("FIX-292's predicate is linear in a call's arguments, nested callbacks, number reads and catch chains, on both paths", () => {
  const judgeOnly = (text) => judgeScript(text, { flags: flagsOf(), context: { protected: false }, target: ES2021 });
  const given = "function kgfixF() {\n  return this.m;\n}\nvar kgfixG = kgfixF.call({ m: 'a' });\nkgfixLib.run({ m: kgfixG }, gs);\n";
  const objects = (n) => Array.from({ length: n }, (_, i) => `{ a${i}: ${i} }`).join(", ");
  const catches = (n, call) => `var kgfixE;\n${`try {\n  ${call}();\n} catch (e) {\n  kgfixE = e;\n}\n`.repeat(n)}kgfixLib.run({ m: kgfixE }, gs);`;
  const nested = (n) => {
    let text = "'x'";
    for (let i = 0; i < n; i++) text = `'x'.replace('x', function () {\n  return ${text};\n})`;
    return `${given}var kgfixT = ${text};\nkgfixLib.run({ m: kgfixT }, gs);`;
  };
  const shapes = [
    ["one call with many object arguments", (n) => `${given}kgfixLib.go(${objects(n)});`],
    ["Object.assign with many object sources", (n) => `${given}var kgfixO = Object.assign({}, ${objects(n)});\nkgfixLib.run(kgfixO, gs);`],
    [
      "replacement callbacks each returning the one before",
      (n) =>
        `${given}var t0 = 'x';\n${Array.from({ length: n }, (_, i) => `var t${i + 1} = 'x'.replace('x', function () {\n  return t${i};\n});`).join("\n")}\nkgfixLib.run({ m: t${n} }, gs);`,
    ],
    [
      "a list written again and again, its numbers summed again and again",
      (n) =>
        `${given}var kgfixL = [1, 2];\n${Array.from({ length: n }, (_, i) => `kgfixL = [${i}, ${i + 1}];`).join("\n")}\nvar kgfixS = 0;\n${"kgfixS = kgfixL[0] + kgfixL[1];\n".repeat(n)}kgfixLib.run({ m: kgfixS }, gs);`,
    ],
    [
      "catches of blocks that call a chain of own functions",
      (n) =>
        `${given}${Array.from({ length: n / 10 }, (_, i) => `function f${i}() {\n  ${i < n / 10 - 1 ? `f${i + 1}();` : "throw 'x';"}\n}`).join("\n")}\n${catches(n, "f0")}`,
    ],
    [
      "catches of blocks that call one long own function",
      (n) => `${given}var kgfixX = 0;\nfunction g() {\n${"  kgfixX = kgfixX + 1;\n".repeat(n / 2)}  throw 'x';\n}\n${catches(n, "g")}`,
    ],
  ];
  for (const [what, make] of shapes) {
    assertLinear(judgeOnly, (k) => make(k), [50, 3_200], 8, what);
    assertLinear(judgeOnly, (k) => `${RHINO_LINE}${make(k)}`, [50, 3_200], 8, `${what}, on the scan`);
  }
  // Nested in the text: deeper than the parser goes, the script is read by the scan.
  assertLinear(judgeOnly, nested, [12, 192], 8, "replacement callbacks nested in each other");
  assertLinear(judgeOnly, nested, [100, 1_600], 8, "replacement callbacks nested in each other, past the parser's depth");
  assertLinear(judgeOnly, (k) => `${RHINO_LINE}${nested(k)}`, [100, 1_600], 8, "replacement callbacks nested in each other, on the scan");
});

// FIX-292, review round 2 (the item's round 3): the readings that carry the script's own text through what the reader
// does not fold stay linear on both paths: a decoding read by its alternatives, a method kept in an own object, a call
// of code the analyzer does not see given text, values caught under one name, lists filled through the own functions
// that return them, callbacks over lists under one parameter name, names that hold one shared source, and decoders and
// encoders read part by part.
test("FIX-292 round 3's readings are linear in the script, on both paths", () => {
  const judgeOnly = (text) => judgeScript(text, { flags: flagsOf(), context: { protected: false }, target: ES2021 });
  const each = (make) => (n) => Array.from({ length: n }, (_, i) => make(i)).join("\n");
  const shapes = [
    [
      "decodings of own parts beside a run-time member",
      each(
        (i) =>
          `function f${i}() {\n  return gs.base64Decode(this.a + this.b);\n}\nkgfixLib.run({ m: f${i}.call({ a: 'c2V0', b: 'Q3Vy', c: A4S.params.k${i} }) }, gs);`,
      ),
    ],
    [
      "replacements by a method kept in an own object",
      each((i) => `var o${i} = { r: String.prototype.replace };\nkgfixLib.run({ m: o${i}.r.call('a{x}${i}', '{x}', A4S.params.k${i}) }, gs);`),
    ],
    ["calls of code the analyzer does not see given text", each((i) => `kgfixLib.run({ m: kgfixLib.fmt('Ticket ${i}: ' + A4S.params.k${i}) }, gs);`)],
    [
      "values caught under one name",
      each((i) => `var e${i};\ntry {\n  throw 'a${i}';\n} catch (x) {\n  e${i} = x;\n}\nkgfixLib.run({ m: e${i} + A4S.params.k${i} }, gs);`),
    ],
    [
      "lists filled through the own functions that return them",
      each(
        (i) =>
          `var l${i} = [];\nfunction g${i}() {\n  return l${i};\n}\ng${i}().push('a${i}');\ng${i}().push(A4S.params.k${i});\nkgfixLib.run({ m: l${i}.join('') }, gs);`,
      ),
    ],
    [
      "callbacks over lists under one parameter name",
      each((i) => `var s${i} = '';\n['a', A4S.params.k${i}].forEach(function (v) {\n  s${i} += v;\n});\nkgfixLib.run({ m: gs.base64Decode(s${i}) }, gs);`),
    ],
    [
      "names that hold one shared source",
      (n) => `var src = ['a', A4S.params.k];\n${each((i) => `var h${i} = src.join('') + ${i};\nkgfixLib.run({ m: h${i} }, gs);`)(n)}`,
    ],
    [
      "JSON texts and URL escapes beside run-time values, decoded",
      each(
        (i) =>
          `var o${i} = JSON.parse('{"date":"' + A4S.params.k${i} + '","app":"' + A4S.params.j${i} + '"}');\nkgfixLib.run({ m: decodeURIComponent('%73et${i} ' + o${i}.date), n: JSON.stringify('Set ' + o${i}.app) }, gs);`,
      ),
    ],
  ];
  for (const [what, make] of shapes) {
    assertLinear(judgeOnly, make, [100, 1_600], 8, what);
    assertLinear(judgeOnly, (k) => `${RHINO_LINE}${make(k)}`, [100, 1_600], 8, `${what}, on the scan`);
  }
});
