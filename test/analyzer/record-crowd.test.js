// A value that may hold more than 16 records keeps their tables for the PERF rules (FIX-242): the unknown
// value a union collapses to carries the records and queries it let go, up to a bound of its own, past which
// one that may be of any table stands for the others.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createSource, parseSource } from "../../build/analyzer/index.js";
import { analyzeScopes } from "../../build/analyzer/scope.js";
import { createValues, describeValue, MAX_CROWD, MAX_UNION, orAnything } from "../../build/analyzer/values.js";
import { createResolver } from "../../build/analyzer/resolve.js";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { assertLinear } from "../support/timing.mjs";

const READ = "g.query();\nwhile (g.next()) gs.info(g.getUniqueValue());\nreturn 1;";
const WINDOW = "g.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));\n";
const tablesOf = (n, last) => Array.from({ length: n }, (_, i) => (i === n - 1 ? last : `x_kg_t${i}`));
const pick = (items) => items.reduceRight((rest, item, i) => `A4S.params.k == ${i} ? ${item} : ${rest}`);

const judge = (script, over = {}, isProtected = false) =>
  judgeScript(script, {
    flags: { write: false, allow: [], force: false, allowProtected: false, ...over },
    context: { protected: isProtected },
    includeInfo: true,
  });
const rulesAt = (verdict, rule) => verdict.findings.filter((f) => f.rule === rule);
const refusedAsHuge = (script) => {
  for (const [over, isProtected] of [
    [{}, false],
    [{ allowProtected: true, reason: "approved" }, true],
  ]) {
    const verdict = judge(script, over, isProtected);
    const huge = rulesAt(verdict, "PERF-HUGE-TABLE");
    assert.deepEqual([verdict.decision, huge.length, huge[0]?.action], ["block", 1, "block"], script.slice(0, 200));
  }
};
const notHuge = (script) => assert.equal(rulesAt(judge(script), "PERF-HUGE-TABLE").length, 0, script.slice(0, 200));

// Each form makes one variable `g` that may hold a record of each table.
const FORMS = [
  ["a choice of new GlideRecord", (tables) => `var g = ${pick(tables.map((t) => `new GlideRecord('${t}')`))};\n`],
  ["a choice of the helper's calls", (tables) => `var g = ${pick(tables.map((t) => `A4S.table('${t}')`))};\n`],
  ["one variable written again and again", (tables) => `var g;\n${tables.map((t, i) => `if (A4S.params.k == ${i}) g = new GlideRecord('${t}');\n`).join("")}`],
  ["a copy of such a variable", (tables) => `var h = ${pick(tables.map((t) => `new GlideRecord('${t}')`))};\nvar g = h;\n`],
  ["a table name chosen from as many", (tables) => `var g = new GlideRecord(${pick(tables.map((t) => `'${t}'`))});\n`],
];

for (const [name, make] of FORMS) {
  for (const n of [MAX_UNION, MAX_UNION + 1, MAX_CROWD, MAX_CROWD + 1, 200]) {
    test(`a full scan of syslog named last of ${n} tables in ${name} is refused as the direct form is`, () => {
      refusedAsHuge(make(tablesOf(n, "syslog")) + READ);
      notHuge(make(tablesOf(n, "syslog")) + WINDOW + READ);
    });
  }
  test(`a read of 16, 17 and ${MAX_CROWD} ordinary tables in ${name} is no read of a huge table, and is judged as unbounded`, () => {
    for (const n of [MAX_UNION, MAX_UNION + 1, MAX_CROWD]) {
      const script = make(tablesOf(n, "x_kg_last")) + READ;
      notHuge(script);
      assert.equal(rulesAt(judge(script), "PERF-UNBOUNDED-QUERY").length, 1);
    }
  });
}

test("past the tables an unknown value keeps, the refusal says the analyzer cannot tell them, not that one is huge", () => {
  const [, make] = FORMS[0];
  const [found] = rulesAt(judge(make(tablesOf(MAX_CROWD + 1, "x_kg_last")) + READ), "PERF-HUGE-TABLE");
  assert.match(found.message, /more tables than the analyzer keeps for one variable/);
  notHuge(make(tablesOf(MAX_CROWD + 1, "x_kg_last")) + WINDOW + READ);
});

test("a write through a choice of 17 records stays refused as on a table the analyzer cannot resolve", () => {
  const script = `var g = ${pick(tablesOf(17, "sys_user_has_role").map((t) => `new GlideRecord('${t}')`))};\ng.initialize();\ng.insert();\nreturn 1;`;
  const verdict = judge(script, { write: true, reason: "approved write" });
  assert.deepEqual([verdict.decision, rulesAt(verdict, "WRITE-UNRESOLVED-TABLE").length], ["block", 1]);
});

// The value of the last expression, and what the rules of reads see in it.
const lastOf = (script) => {
  const parsed = parseSource(createSource(script));
  assert.ok(parsed.ok, "the script must parse");
  const values = createValues(analyzeScopes(parsed.program));
  const value = values.valueOf(parsed.program.body.at(-1).expression);
  return [value.map(describeValue), orAnything(value).map(describeValue)];
};

test("the unknown value keeps each record once, and one for all past its bound", () => {
  const made = (n) => pick(tablesOf(n, "syslog").map((t) => `new GlideRecord('${t}')`));
  const [plain, read] = lastOf(made(17));
  assert.deepEqual([plain, read.length, read.at(-1)], [["?"], 18, "?"]);
  assert.ok(read.some((v) => v.includes("GlideRecord,syslog")));
  assert.equal(new Set(read).size, 18);
  // The union fills again after it collapses, so some of the records stand beside the unknown value.
  const [, all] = lastOf(made(200));
  assert.ok(all.length > MAX_CROWD && all.length <= MAX_CROWD + MAX_UNION + 1, `${all.length} values`);
  assert.equal(all.filter((v) => v.includes("GlideRecord,*")).length, 1);
});

test("a step on a choice of 17 queries keeps each query with the step", () => {
  const queries = pick(tablesOf(17, "syslog").map((t) => `new GlideQuery('${t}')`));
  const [plain, read] = lastOf(`(${queries}).where('active', true)`);
  assert.deepEqual([plain, read.filter((v) => v.includes("where")).length], [["?"], 17]);
  // A query of more steps than the bound is one of any table.
  const [, long] = lastOf(`(${queries})${".where('active', true)".repeat(MAX_CROWD + 1)}`);
  assert.deepEqual([long.length, long[0].includes("*")], [2, true]);
});

test("variables that hold each other's records settle, with every record kept", () => {
  const writes = tablesOf(17, "syslog").map((t, i) => `if (A4S.params.k == ${i}) g = new GlideRecord('${t}');`);
  refusedAsHuge(`var g, h;\n${writes.join("\n")}\nh = g;\ng = h;\n${READ}`);
});

// Each variable of a ring may hold the record of every one after it.
const ring = (n, last, make = (t) => `new GlideRecord('${t}')`, step = "") => {
  const tables = tablesOf(n, last);
  return (
    tables.map((t, i) => `var g${i} = ${make(t)};`).join("\n") +
    "\n" +
    tables.map((_, i) => `if (A4S.params.k == ${i}) g${i} = g${(i + 1) % n}${step};`).join("\n") +
    "\nvar g = g0;\n"
  );
};

test("a ring of variables keeps the records it gains, and past its turns that there are more", () => {
  for (const n of [17, 24, 40, 90]) refusedAsHuge(ring(n, "syslog") + READ);
  notHuge(ring(20, "x_kg_last") + READ);
  notHuge(ring(90, "x_kg_last") + WINDOW + READ);
});

test("keeping the records is linear in the script", () => {
  const ordinary = (n) => tablesOf(n, "x_kg_last");
  const written = ordinary(80)
    .map((t, i) => `if (A4S.params.k == ${i}) g0 = new GlideRecord('${t}');`)
    .join("\n");
  const shapes = [
    ...FORMS.filter(([name]) => name.includes("written")).map(([name, make]) => [name, (n) => make(ordinary(n)) + READ]),
    ["copies of a long choice", (n) => `var g0;\n${written}\n${Array.from({ length: n }, (_, i) => `var g${i + 1} = g${i};\ng${i + 1}.query();`).join("\n")}`],
    ["uses of a long choice", (n) => `var g0;\n${written}\n${"g0.addQuery('active', true);\ng0.query();\n".repeat(n)}`],
    [
      "a cycle of queries",
      (n) =>
        `var q0;\n${written.replaceAll("g0 = new GlideRecord", "q0 = new GlideQuery")}\n${Array.from({ length: n }, (_, i) => `var q${i + 1} = q${i}.where('f${i}', 1);`).join("\n")}\nq0 = q${n};\nq0.select();`,
    ],
    ["a ring of records", (n) => ring(n, "x_kg_last") + READ],
    ["a ring of queries", (n) => ring(n, "x_kg_last", (t) => `new GlideQuery('${t}')`, ".where('active', true)") + "g.select();"],
  ];
  for (const [what, make] of shapes) assertLinear((text) => judge(text), make, [100, 800], 8, what);
});

// The bound itself, on sets of numbers in place of records: a cost that only grows linearly does not show it.
test("a variable of a ring gains what a union let go in a bounded number of turns", () => {
  const readsEach = (n) => {
    let reads = 0;
    const ring = Array.from({ length: n }, (_, i) => ({ i }));
    const valueOf = createResolver({
      definitions: (binding) => [{ own: binding.i }, { of: ring[(binding.i + 1) % n] }],
      read: (expr) => (reads++, expr.of ? valueOf(expr.of) : new Set([expr.own])),
      union: (values) => new Set(values.flatMap((value) => [...value])),
      same: (a, b) => a.size === b.size && [...a].every((item) => b.has(item)),
      turn: (next) => next,
      unknown: new Set(["?"]),
      collapsed: (value) => value.size > 4,
      start: new Set(),
      withUnknown: (value, next, closed) => new Set([...value, ...(next && !closed ? next : []), "?"]),
      work: () => reads,
    });
    const held = valueOf(ring[0]);
    assert.ok(held.has("?") && held.size < 40, `a ring of ${n}: ${held.size} values held`);
    return reads / n;
  };
  const short = readsEach(100);
  assert.ok(readsEach(400) <= short * 1.1, "the turns do not grow with the ring");
});
