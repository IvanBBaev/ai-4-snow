import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeScript, createSource, fallbackFindings } from "../../build/analyzer/index.js";
import { assertLinear } from "../support/timing.mjs";
import { registerScans, sizes } from "../support/fallback-shapes.mjs";

const HUGE_LOGS = "var gr = new GlideRecord('syslog');";
const HUGE_WINDOW = "gr.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));";
const HUGE_QUERY = "gr.query();\nwhile (gr.next()) gs.info(gr.message);";
const scansHuge = (script, options) =>
  fallbackFindings(createSource(`for each (var k in [1]) {}\n${script}`), options).some((f) => f.rule === "PERF-HUGE-TABLE");

registerScans(test, 1);

test("the scan is linear on deep patterns and chains", () => {
  const scan = (script) => fallbackFindings(createSource(script));
  // Review round 7: patterns thousands of levels deep, read without recursion; the sizes are levels.
  const deep = [
    ["an object pattern", (n) => `var ${"{ a: ".repeat(n)}x${" }".repeat(n)} = d;`],
    ["an object and array pattern", (n) => `var ${"{ a: [".repeat(n)}x${"] }".repeat(n)} = d;`],
    ["a parameter pattern", (n) => `function f(${"{ a: ".repeat(n)}x${" }".repeat(n)}) {}`],
    ["an arrow's parameter pattern", (n) => `var f = (${"{ a: ".repeat(n)}x${" }".repeat(n)}) => 1;`],
  ];
  for (const [what, text] of deep) assertLinear(scan, text, sizes([250, 8_000]), 8, what);
  // FIX-156 review round 10's finding 6: a chain of variables, each the one before and a literal, from a javascript:
  // value, read by step 4's chains; the sizes are variables. Quadratic work costs 64 times as much, which this bound of
  // 24 holds below (the reviewer's measure: 34 times).
  const variables = (n) => `var q0 = 'x_kg_a=javascript:k(); ';\n${Array.from({ length: n }, (_, i) => `var q${i + 1} = q${i} + 'k${i}';`).join("\n")}`;
  assertLinear(scan, variables, sizes([400, 3_200]), 3, "a chain of variables, each the one before and a literal, from a javascript: value");
});

// FIX-156 review round 12's finding 3: values that each end in the keyword's first characters and are appended with the
// rest of it and a harmless call, handed to a script include; their known parts parse as code, and each was read with
// the whole script around it (the reviewer's measure: 43 times for 8 times the values). The text test of the script
// around the values is read once, and the known parts the never list reads are bounded (past it, refused unread).
test("FIX-156's edge seeds are linear: many values, each a literal that ends in the keyword's first characters, appended with the rest and a harmless call, on both paths", () => {
  const values = (n) =>
    Array.from({ length: n }, (_, i) => `var kgfixQ${i} = 'kgfixB${i} = 1; javasc'; kgfixQ${i} += 'ript:kgfixRun()'; new KgfixInclude().run(kgfixQ${i});`).join(
      "\n",
    );
  assertLinear((text) => analyzeScript(text), values, sizes([100, 800]), 3, "values ending in the keyword's first characters, each appended");
  assertLinear(
    (text) => analyzeScript(`for each (var k in [1]) {}\n${text}`),
    values,
    sizes([100, 800]),
    3,
    "values ending in the keyword's first characters, each appended, on the text scan",
  );
});

// FIX-156 review round 13 (round 14): values that each spell javascript: across three parts, none with 6 of its
// characters (finding 2: the readings follow the parts in order, each value once), and reads of the run's parameters
// handed on in a run whose --file text holds a value's script that runs to its end (finding 1: the fold follows each
// read's uses once, and fails closed on the first it does not model), on both paths; the sizes are values.
test("FIX-156's keyword across parts and the fold's reads are linear: many values, each spelling javascript: across three parts, and many reads of the parameters handed on, on both paths", () => {
  const across = (n) =>
    Array.from(
      { length: n },
      (_, i) => `var kgfixQ${i} = 'kgfixB${i} = 1; java'; kgfixQ${i} += 'scr'; kgfixQ${i} += 'ipt:kgfixRun()'; new KgfixInclude().run(kgfixQ${i});`,
    ).join("\n");
  const reads = (n) =>
    Array.from(
      { length: n },
      (_, i) =>
        `var kgfixR${i} = A4S.params.kgfixQ; kgfixR${i} += 'k${i}'; new KgfixInclude().run(kgfixR${i}); var kgfixO${i} = {}; kgfixO${i}.q = kgfixR${i};`,
    ).join("\n");
  const files = { kgfixQ: "x_kg_a=javascript:kgfixRun(); " };
  for (const [prefix, where] of [
    ["", ""],
    ["for each (var k in [1]) {}\n", ", on the text scan"],
  ]) {
    assertLinear((text) => analyzeScript(prefix + text), across, sizes([100, 800]), 3, `values spelling javascript: across three parts${where}`);
    assertLinear((text) => analyzeScript(prefix + text, { files }), reads, sizes([100, 800]), 3, `reads of the parameters handed on${where}`);
  }
});

test("the text scan ties windows in time that grows with the script (FIX-125)", () => {
  const shapes = {
    "records in functions": (n) => `function f${n}() { ${HUGE_LOGS} ${HUGE_WINDOW} ${HUGE_QUERY} }`,
    "records of one name in a variable": (n) =>
      `${n === 0 ? "var T = 'syslog';" : ""} var g${n} = new GlideRecord(T); g${n}.addQuery('sys_created_on', '>=', x); g${n}.query();`,
    "uses of one record": (n) => (n === 0 ? `${HUGE_LOGS} ${HUGE_WINDOW}` : "gr.query(); show(gr);"),
    "windows of one record": (n) => (n === 0 ? HUGE_LOGS : `if (a) { ${HUGE_WINDOW} }${n === 1 ? ` ${HUGE_WINDOW}` : ""}`),
    "variables given again and again": (n) => (n === 0 ? `var w; ${HUGE_LOGS} gr.addQuery('sys_created_on', '>=', w); gr.query();` : "f(w); var w = w + 1;"),
  };
  for (const [name, line] of Object.entries(shapes)) {
    const script = (n) => ["for each (var k in [1]) {}", ...Array.from({ length: n }, (_, i) => line(i))].join("\n");
    const findings = assertLinear((text) => fallbackFindings(createSource(text)), script, [500, 4_000], 6, name);
    assert.ok(!findings.some((f) => f.rule === "PERF-HUGE-TABLE"), name);
  }
  // An operand deep in parentheses.
  const deep = `${"(y + ".repeat(20_000)}y${")".repeat(20_000)}`;
  assert.equal(scansHuge(`${HUGE_LOGS} gr.addEncodedQuery('sys_created_on>=' + ${deep}); ${HUGE_QUERY}`), false);
  // Conditions inside one another, and an operand that holds them all.
  const nested = (n) => `for each (var k in [1]) {}\n${HUGE_LOGS} ${"gr.addQuery('a' + (".repeat(n)}x${"));".repeat(n)} ${HUGE_WINDOW} gr.query();`;
  assertLinear((text) => fallbackFindings(createSource(text)), nested, [500, 4_000], 6, "conditions inside one another");
});

test("the scan reads a long identifier once (FIX-117)", () => {
  const scan = (script) => fallbackFindings(createSource(script));
  // One name alone, one with a digit after each letter, and one a call reads; the sizes are characters.
  const names = [
    ["one name", (n) => `var = ;\n${"a".repeat(n)}`],
    ["a name of letters and digits", (n) => `var = ;\n${"a1".repeat(n / 2)}`],
    ["a method's name", (n) => `var gr = ;\ngr.${"a".repeat(n)}();`],
  ];
  for (const [what, text] of names) assertLinear(scan, text, sizes([12_500, 200_000]), 4, what);
});

test("an arrow function's parameter is found after digits and other letters as before (FIX-117)", () => {
  // The parameter hides the name the body uses, the platform's class or a variable that holds a table's name: a scan that
  // loses the parameter after digits or after a letter outside ASCII leaves the table resolved.
  const rules = (script) => new Set(fallbackFindings(createSource(script)).map((f) => f.rule));
  const forms = [
    (before) => `var = ;\nvar f = ${before}GlideRecord => { var r = new GlideRecord('incident'); r.deleteMultiple(); };`,
    (before) => `var = ;\nvar T = 'incident';\nvar f = ${before}T => { var r = new GlideRecord(T); r.deleteMultiple(); };`,
  ];
  for (const form of forms) {
    for (const before of ["", "1", "123", "\u00e9", "("]) {
      assert.ok(rules(form(before)).has("WRITE-UNRESOLVED-TABLE"), form(before));
    }
  }
});
