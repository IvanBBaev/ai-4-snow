// The growth of the readers that ask the same question of each part of a value (FIX-321), in a process of its own
// under the per-file CI deadline.
import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { assertLinear } from "../support/timing.mjs";

const FLAGS = { write: false, allow: [], force: false, allowProtected: false };
const judge = (text) => judgeScript(text, { flags: FLAGS, context: { protected: false }, target: { es: "es2021", scope: "global" } });

/** A script that groups its records in `o` by a function whose body is n times `line`. */
const grouping = (line, head = "var o = {};") => {
  return (n) =>
    `${head}\nfunction add(p) {\n${Array.from({ length: n }, (_, i) => line(i)).join("\n")}\n}\nvar gr = new GlideRecord('incident');\ngr.setLimit(100);\ngr.query();\nwhile (gr.next()) add(gr);\ngs.info(JSON.stringify(o));\n`;
};
/** A pair of values written n times, each from both of the pair before: `pair(i, j)` writes the i-th from the j-th. */
const pairs = (first, pair, use) => (n) => `${first}\n${Array.from({ length: n }, (_, i) => pair(i + 1, i)).join("\n")}\n${use(n)}\n`;

// A member written from itself asks each of its writes, and each write asks the member again: read afresh, n repeats
// took n to the power of the steps followed (three repeats of the first form 7 s, four over a minute).
const GROUPINGS = [
  ["a list in a member's member", grouping((i) => `o.r = o.r || {}; o.r[p.f${i}] = o.r[p.f${i}] || []; o.r[p.f${i}].push(p.sys_id + '');`)],
  ["the same by a test", grouping((i) => `o.r = o.r ? o.r : {}; o.r[p.f${i}] = o.r[p.f${i}] ? o.r[p.f${i}] : []; o.r[p.f${i}].push(p.sys_id + '');`)],
  ["the same by ||=", grouping((i) => `o.r ||= {}; o.r[p.f${i}] ||= []; o.r[p.f${i}].push(p.sys_id + '');`)],
  [
    "lists of objects in an object of objects",
    grouping((i) => `o.a = o.a || {}; o.a[p.f${i}] = o.a[p.f${i}] || {}; o.a[p.f${i}].l = o.a[p.f${i}].l || []; o.a[p.f${i}].l.push({ v: p.f${i} + '' });`),
  ],
  ["an object in a list's element", grouping((i) => `o.l = o.l || []; o.l[0] = o.l[0] || {}; o.l[0].c = o.l[0].c || []; o.l[0].c.push(p.f${i} + '');`)],
  [
    "several objects",
    (n) =>
      grouping(
        (i) => `o${i % 4}.r = o${(i + 1) % 4}.r || {}; o${i % 4}.r[p.f${i}] = o${(i + 1) % 4}.r[p.f${i}] || []; o${i % 4}.r[p.f${i}].push(p.sys_id + '');`,
        "var o = {}, o0 = {}, o1 = {}, o2 = {}, o3 = {};",
      )(4 * n),
  ],
  [
    "members written from each other",
    grouping(
      (i) => `o.a = o.b || {}; o.b = o.a || {}; o.a[p.f${i}] = o.b[p.f${i}] || []; o.b[p.f${i}] = o.a[p.f${i}] || []; o.a[p.f${i}].push(p.sys_id + '');`,
    ),
  ],
  [
    "an own function's results",
    grouping(
      (i) => `o.r = o.r || {}; o.r[p.f${i}] = kgfixList(o.r[p.f${i}]); o.r[p.f${i}].push(p.sys_id + '');`,
      "var o = {};\nfunction kgfixList(x) {\n  return x ? x : [];\n}",
    ),
  ],
  ["a list's copies", grouping((i) => `o.r = o.r || {}; o.r[p.f${i}] = (o.r[p.f${i}] || []).concat([p.sys_id + '']);`)],
  ["a list's elements in a loop", grouping((i) => `o.l = o.l || []; for (var v${i} of o.l) { o.l[${i}] = v${i} || []; v${i}.push(p.f${i} + ''); }`)],
  ["a list's elements in a callback", grouping((i) => `o.l = o.l || []; o.l.forEach(function (v) { o.l.push(v || p.f${i}); v.push(p.f${i} + ''); });`)],
  ["a list's elements by a pattern", grouping((i) => `o.r = o.r || []; var [x${i}] = o.r; o.r[0] = x${i} || []; o.r[0].push(p.f${i} + '');`)],
  ["a method kept in a member", grouping((i) => `o.m = o.m || ''.replace; o.m.call(p.f${i} + '', 'a', 'b');`)],
  ["a function kept in a member", grouping((i) => `o.f = o.f || function (x) { return x; }; o.f.call(o, p.f${i});`)],
  ["a member's member by &&", grouping((i) => `o.r = o.r && o.r; o.r[p.f${i}] = o.r[p.f${i}] && o.r[p.f${i}]; o.r[p.f${i}].push(p.sys_id + '');`)],
];

// A list variable written from itself, and an element of it used: each write asks for the elements of the one variable.
const rewritten = (value) => (n) => `var rows = [];\n${`rows = ${value};\n`.repeat(n)}rows[0].push('a');\n`;
const REWRITTEN = [
  ["a list concat to itself", rewritten("rows.concat(['a'])")],
  ["the same with a default", rewritten("(rows || []).concat(['a'])")],
  ["a list spread into the next", rewritten("[...rows, 'a']")],
  ["a list copied by slice", rewritten("rows.slice(0)")],
];

test("a list variable written from itself is judged in time linear in the writes (FIX-321)", () => {
  for (const [what, make] of REWRITTEN) {
    assertLinear(judge, make, [2, 6], 6, `${what}, few`);
    // The elements kept fill up to their bound of 256 between the two sizes, so the bound here is wider.
    assertLinear(judge, make, [64, 512], 10, what);
  }
});

test("a member written from itself is judged in time linear in the repeats, whatever writes it (FIX-321)", () => {
  // Three repeats first: a reader that asks again fails there, at the first form, and not at the sizes below.
  for (const [what, make] of GROUPINGS) assertLinear(judge, make, [1, 3], 8, `${what}, few`);
  for (const [what, make] of GROUPINGS) assertLinear(judge, make, [32, 256], 4, what);
});

// A pair of values, each written from both of the pair before: read afresh, the first value is read 2 to the n times.
const twoWrites = (i, j) => `var a${i} = a${j}; a${i} = b${j}; var b${i} = b${j}; b${i} = a${j};`;
const members = (i, j) => `o.a${i} = o.a${j} || o.b${j}; o.b${i} = o.b${j} || o.a${j};`;
const PAIRS = [
  ["lists, for their length", pairs("var a0 = ['a'], b0 = ['b'];", twoWrites, (n) => `kgfixLib.run({ m: 'x' + (a${n}.length + 1) }, gs);`)],
  ["errors, for their message", pairs("var a0 = new Error('a'), b0 = new Error('b');", twoWrites, (n) => `kgfixLib.run({ m: a${n}.message }, gs);`)],
  [
    "functions in members",
    pairs("var o = {};\no.a0 = function (x) { return x; }; o.b0 = function (x) { return x; };", members, (n) => `kgfixLib.run({ m: o.a${n}('a') }, gs);`),
  ],
  ["lists in members", pairs("var o = {};\no.a0 = [[]]; o.b0 = [[]];", members, (n) => `kgfixLib.run({ m: o.a${n}[0][0] }, gs);`)],
];

test("a value written from a pair of values, each from the pair before, is judged in time linear in the pairs (FIX-321)", () => {
  for (const [what, make] of PAIRS) {
    assertLinear(judge, make, [6, 20], 3, `${what}, few`);
    assertLinear(judge, make, [32, 256], 4, what);
  }
});

// An answer read inside a cycle stands on what the cycle's other values held then: here, once they hold more, the
// function `.call` runs may be any, and the answer kept from before would lose the never finding.
test("an answer that stands on a value still being read is read again once that value holds more (FIX-321)", () => {
  const script = `var o = {};
function add(p) {
  o.r[p.k].call(o, p.x);
  o.r[p.k] = o.r.s[0] || function (x) {
    return x;
  };
  o[p.k].forEach(function (u) {
    o.r = u;
  });
  o.r = o.r.s[0];
}
`;
  const { decision, findings } = judge(script);
  assert.equal(decision, "block");
  const never = ["NEVER-EVIDENCE", "NEVER-CONTROL", "NEVER-PLATFORM-APP", "NEVER-TABLE-ACCESS"];
  assert.deepEqual(
    never.filter((rule) => !findings.some((finding) => finding.rule === rule)),
    [],
  );
});

// Each of these reads a value inside its own cycle, where the function called may be any. An answer kept without the
// state it stood on is given again after that state grew, and the never finding is lost.
const STANDS = [
  // The first needs the state both noted for a list being read and handed on to the question that asked.
  ["a list's elements", "var o = {}, l = l[f] || [];\nl[j] = o.a[l]().call(o);\n"],
  ["a function's results", "var o = {}, l = m || function () { return l(x); };\nvar m = o[[]];\no.a = l(l);\ng.call(x);\no.a.call(o);\n"],
  ["a variable's functions", "var f = function () { return m; };\nvar l = m(l);\nvar m = l[l] || f;\nm[0] = m(x);\n"],
];

test("an answer is kept with the state of each value still being read that it stood on (FIX-321)", () => {
  for (const [what, script] of STANDS) {
    const { decision, findings } = judge(script);
    assert.equal(decision, "block", what);
    assert.ok(
      findings.some((finding) => finding.rule === "NEVER-EVIDENCE"),
      what,
    );
  }
});

// Inside a `with`, `rows` may be the object's member: its elements are not the variable's, whose kept answer would lose
// the never finding.
test("a name inside a with is not answered from the variable of that name (FIX-321)", () => {
  const { decision, findings } = judge(`var o = {}, rows = [], b = [], q = [], k = 'r';
b = [...rows, o.r[p.k]];
with (o) { rows = rows.concat({ l: rows }); }
gs.info(rows[0].length + 1);
rows = rows.filter(function (x) { o.r = rows; return x; });
`);
  assert.equal(decision, "block");
  assert.ok(findings.some((finding) => finding.rule === "NEVER-EVIDENCE"));
});

// The bound counts the steps from the question asked, so an answer kept for a value two questions reach is one at each
// distance: the one found from near must not stand for the one past the bound.
const rulesOf = (script) => new Set(judge(script).findings.map((finding) => finding.rule));
const chain = (first, step, n) => [first, ...Array.from({ length: n }, (_, i) => step(i + 1, i))].join("\n");
const orders = (near, far) => [
  [near, far],
  [far, near],
];

test("a value past the bound of 64 steps blocks, whichever value nearer to its start is asked first (FIX-321)", () => {
  const script = (last, asked) =>
    `${chain("var v0 = new Error('a');", (i, j) => `var v${i} = v${j};`, last)}\n${asked.map((i) => `kgfixLib.run({ m: v${i}.message }, gs);`).join("\n")}\ngs.info('sys_audit');\n`;
  for (const last of [64, 65])
    for (const asked of orders(32, last)) {
      assert.equal(judge(script(last, asked)).decision, "block", `v${asked.join(", then v")}`);
      assert.ok(rulesOf(script(last, asked)).has("NEVER-EVIDENCE"), `v${asked.join(", then v")}`);
    }
  // Just inside the bound the message is read.
  assert.equal(judge(script(63, [32, 63])).decision, "warn");
});

test("a method past the bound of 16 steps may be any, whichever member nearer to its start is asked first (FIX-321)", () => {
  const script = (asked) =>
    `var o = {};\n${chain("o.v0 = ''.replace;", (i, j) => `o.v${i} = o.v${j};`, 20)}\nfunction add(p) {\n${asked.map((i) => `  o.v${i}.call(p.x, 'a', 'b');`).join("\n")}\n}\n`;
  const never = (asked) => [...rulesOf(script(asked))].filter((rule) => rule.startsWith("NEVER-"));
  const any = never([16]);
  assert.ok(any.includes("NEVER-EVIDENCE") && any.length > 1, any.join());
  for (const asked of orders(8, 16)) assert.deepEqual(never(asked), any, `o.v${asked.join(", then o.v")}`);
  assert.deepEqual(never([8]), []);
});
