import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeScript, createSource, fallbackFindings } from "../../build/analyzer/index.js";
import { UNDER_COVERAGE, assertLinear } from "../support/timing.mjs";

// Under coverage no ratio is asserted, so these tests use the small size and twice it (FIX-151).
const sizes = ([small, large]) => (UNDER_COVERAGE ? [small, small * 2] : [small, large]);

// The cost of the text scan against the size of its input, apart from fallback.test.js: under coverage a file may take
// 180 s, and these tests measure the most work in the suite (FIX-151).

const HUGE_LOGS = "var gr = new GlideRecord('syslog');";
const HUGE_WINDOW = "gr.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));";
const HUGE_QUERY = "gr.query();\nwhile (gr.next()) gs.info(gr.message);";
const scansHuge = (script, options) =>
  fallbackFindings(createSource(`for each (var k in [1]) {}\n${script}`), options).some((f) => f.rule === "PERF-HUGE-TABLE");

test("the scan is linear on adversarial input", () => {
  const units = [
    "`${",
    "/*\n",
    "'",
    "/",
    "a.",
    "x[",
    "\\",
    "${`",
    "gr.update(",
    "gr.get(",
    "a=",
    "a = new GlideRecord(",
    "a = new B(",
    "new GlideRecord(t); t += 'x' + s; gr.update();\n",
  ];
  // B-259's class words (review round 5): expressions and patterns that never end, a namespace
  // passed along a chain of locals written last to first, `with` on a namespace, `this`, nested
  // parameter lists and operands.
  const classWords = ["a=(", "a=B(", "a=[", "}=", ")=>", ").a", "with(SNC){", "with(SNC)", "function f(){}this.a;", "`${a=(", "a=x.Commit("];
  // Review round 6: dotted chains longer than the scan reads, and patterns and parameter lists
  // longer than its reach.
  const pastCaps = ["x_kg_app.a.b.c.d.e.f.g.h.i.Commit;", "f().a.b.c.d.e.f.g.h.i.j;"];
  // Review round 8: members by a name the scan spells or cannot spell beside a switch method's
  // name, and values, `with` objects and computed keys read whole however long.
  const wholeReads = [
    "x[k]('setCurrentUpdateSetId');",
    "var m = 'setCurrentApplicationId'; gs[m](i);",
    "a=(x_kg_app,",
    "a=(b,",
    "with(a||",
    "var{[k]:X}=SNC;X.Commit;",
    "a=c?0:",
  ];
  // FIX-110: a class-word member's use read from the text around it, through the literals that hold
  // it, a data call's arguments, the locals of records and parsed data, and the run's parameters.
  const classWordUses = [
    "v.Commit||",
    "gs.info(v.Commit,",
    "[v.Commit,\n",
    "{a:v.Commit,",
    "return{a:[v.Commit]};",
    "function f(){return this.Commit;}",
    "var p=JSON.parse(t);p.Commit;",
    "A4S.params.Commit;",
    "x.Commit.find(i).run();",
    "var{Commit:C}=v;C(",
    "v.commit=",
    // Review round 3: many small functions that each declare and assign the same name, assignments
    // in `with` bodies, and computed writes on a local of a literal beside a data call.
    "function f(){var a;a=v.Commit;}",
    "with(o){a=v.Commit;}",
    "g={};g[A4S.params.k]=1;gs.info(v.Commit);",
  ];
  const repeatTo = (unit) => (size) => unit.repeat(Math.ceil(size / unit.length));
  const tables = (size) => Array.from({ length: size / 40 }, (_, i) => `g = new GlideRecord('t${i}'); g.update();`).join("\n");
  // FIX-112: members read by reflection, through aliases, `.bind`, `with` and destructuring, values
  // enumerated, string arguments that name a switch method, calls of a call's result, and a bare
  // property-write method inside `with`, called or run through `call` or `apply`.
  const reflection = [
    "Reflect.get(",
    "Reflect.get(gs,'x')(",
    "var R=Reflect;R.get(o,k);",
    "Reflect.get.bind(o,",
    "Object.getOwnPropertyDescriptor(o,k).value(",
    "with(Reflect)get(",
    "var{get}=Reflect;",
    "f(Reflect,",
    "[Reflect][0].get(",
    "Object.values(",
    "x.getOwnPropertyDescriptor(",
    "var S=R;",
    "f('setCurrentApplicationId',",
    "f()(",
    "with(o){set(",
    "with(o){set.call(t,",
    "with(o){set.apply(t,[",
    "Object.values(gs);\n",
    "o.getOwnPropertyDescriptor;\n",
  ];
  const pad = `/*${"x".repeat(2100)}*/`;
  const chain = (links) =>
    Array.from({ length: links }, (_, i) => `var k${links - i} = k${links - i - 1};`)
      .join(" ")
      .replace(/k0;$/, "x_kg_app;");
  // B-259's long shapes (review rounds 5 to 8), each built to the size.
  const long = [
    ["a chain of 8 locals, then `a=(`", (size) => `${chain(8)}\n${"a=(".repeat(Math.ceil(size / 3))}`],
    ["a chain of 400 locals, then `a=(`", (size) => `${chain(400)}\n${"a=(".repeat(Math.ceil(size / 3))}`],
    ["500 open braces, then `}=`", repeatTo(`${"{".repeat(500)}${"}=".repeat(500)};`)],
    ["parameter lists 90 deep", repeatTo(`${"function f(".repeat(90)}${"{a}".repeat(300)}${")".repeat(90)};`)],
    ["900 parentheses, then `).a`", repeatTo(`${"(".repeat(900)}${").a".repeat(900)};`)],
    ["a padded pattern of a namespace", repeatTo(`var { ${pad} Commit: C } = x_kg_app;\n`)],
    ["a padded parameter pattern", repeatTo(`function f(a ${pad}, { Commit: C }) {}\n`)],
    ["a long string beside a namespace", repeatTo(`var t = '${"x".repeat(2100)}' && x_kg_app; t.Commit;\n`)],
    ["sequences before a namespace", (size) => `${"a=(b,".repeat(Math.ceil(size / 5))}\nb = x_kg_app;`],
    // FIX-112: reflection at length.
    ["getters inside one another", (size) => `${"Reflect.get(".repeat(Math.ceil(size / 13))}${")".repeat(Math.ceil(size / 13))}`],
    ["an alias of Reflect read again and again", (size) => `var R = Reflect;\n${"R.get(o, k);".repeat(Math.ceil(size / 12))}`],
    [
      "aliases of Reflect in a row",
      (size) => `var a0 = Reflect;\n${Array.from({ length: Math.ceil(size / 20) }, (_, i) => `var a${i + 1} = a${i};`).join("\n")}`,
    ],
    ["Reflect handed on again and again", (size) => `f(${"Reflect, ".repeat(Math.ceil(size / 9))}0);`],
    ["calls of calls' results in a row", (size) => `${"f()".repeat(Math.ceil(size / 3))}(1);`],
    // FIX-110: a class-word member deep in the literals of the script's result, each read through them.
    ["class-word members 100 literals deep", repeatTo(`return ${"{a:[".repeat(100)}v.Commit${"]}".repeat(100)};\n`)],
    // FIX-156 review round 3: a pattern of overlapping alternatives, and a literal search, as long as the script.
    ["a pattern of overlapping alternatives", (size) => `x.addQuery('${"a".repeat(30)}'.replace(/${"(a|aa)".repeat(Math.ceil(size / 6))}b/, 'x'));`],
    [
      "a literal search as long as the script",
      (size) => `x.addQuery('${"a".repeat(Math.ceil(size / 2))}'.replace('${"a".repeat(Math.ceil(size / 2) - 1)}b', 'x'));`,
    ],
    // FIX-156's step 4: a variable that holds a javascript: value, joined to itself again and again;
    // brackets that never close, before white space as long.
    ["a variable joined again and again", (size) => `var q = 'x_kg_a=javascript:k();';\n${"q+".repeat(Math.ceil(size / 2))}'x';`],
    ["open parentheses, then white space", (size) => `${"('a'+".repeat(Math.ceil(size / 10))}${" ".repeat(Math.ceil(size / 2))}`],
  ];
  // FIX-156 review round 2: the folds' aliases, chains and lists, and the texts a variable or a
  // parameter the scan does not follow may hold, read once however often a condition reads them.
  const folds = [
    "var c=String.fromCharCode;x.addQuery(c(106));",
    "x.addQuery('a'.replace('a','b').toLowerCase());",
    "x.addQuery(String.fromCharCode.apply(null,[106,97]));",
    "var q='a';q+='b';x.addQuery(q);",
    "function f(p){x.addQuery(p);}f('a');",
    "with(o){x.addQuery(a);}",
    // Review round 3: the fold's budget, which repeats spend.
    "x.addQuery('ab'.repeat(30000));",
    // Step 4: chains of + around javascript: values, long, inside calls and parentheses one another,
    // with literals inside their operands, and with keywords split inside calls.
    "x.addQuery('x_kg_a=javascript:k();'+v+",
    "'x_kg_a=javascript:k();'+v+",
    "n*'x_kg_a=javascript:k();'+",
    "('x_kg_a=javascript:k();'+",
    "f('x_kg_a=java'+'script:k();')+",
  ];
  // FIX-285 review round 1: `with` blocks beside bare `caller` reads (a body each read looked up once), Reflect's apply
  // through aliases and patterns, functions stored on records and bare names called inside `with` on one, an array
  // method's thisArg through its own call, and the script's own list's push run through apply on itself.
  const receivers = [
    "with(o){}caller;\n",
    "var r = Reflect; var a = r.apply; a(f, g, []);\n",
    "var { apply: a } = Reflect; a(f, g, []);\n",
    "var gr = new GlideRecord('x_kg_t'); gr.m = f; gr.m();\n",
    "var gr = new GlideRecord('x_kg_t'); with (gr) { m(); }\n",
    "with(gr){with(o){m();}}\n",
    "var l = [gr]; l.push.apply(l, [gr]);\n",
    "Array.prototype.forEach.call(l, f, gr);\n",
    // Review round 2: functions put on a record or beside it, under a conversion's name or one the script calls.
    "var gr = new GlideRecord('x_kg_t'); gr.toString = f; o.m(); gr['m'] = f;\n",
    "var o = { r: gr, toJSON: f, m: g };\n",
    "kgfixRun.call(new Map([[1, gr]]), arguments);\n",
  ];
  const shapes = [
    ...[...units, ...classWords, ...pastCaps, ...wholeReads, ...reflection, ...classWordUses, ...receivers, ...folds].map((unit) => [
      JSON.stringify(unit),
      repeatTo(unit),
    ]),
    ["a table per line", tables],
    ...long,
  ];
  const scan = (script) => fallbackFindings(createSource(script));
  // The small size is over the scan's fixed limits (MAX_ARGUMENTS_SCAN, 4,096, is the longest), so a
  // character costs about the same in both, up to 5 times on a busy machine. Quadratic work costs up to 32.
  for (const [what, text] of shapes) assertLinear(scan, text, sizes([6_400, 204_800]), 8, what);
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
