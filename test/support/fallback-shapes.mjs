// Distribute the same inputs over processes without changing timing sizes or ratios.
import { createSource, fallbackFindings } from "../../build/analyzer/index.js";
import { UNDER_COVERAGE, assertLinear } from "./timing.mjs";

export const sizes = ([small, large]) => (UNDER_COVERAGE ? [small, small * 2] : [small, large]);
function buildShapes() {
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
  return shapes;
}
const shapes = buildShapes();
export const scanTitles = shapes.map(([what], i) => "linear text scan " + i + ": " + what);
export function registerScans(test, part) {
  const scan = (script) => fallbackFindings(createSource(script));
  // The small size is over the scan's fixed limits (MAX_ARGUMENTS_SCAN, 4,096, is the longest), so a
  // character costs about the same in both, up to 5 times on a busy machine. Quadratic work costs up to 32.
  for (let i = part - 1; i < shapes.length; i += 3) {
    const [what, text] = shapes[i];
    test(scanTitles[i], () => {
      assertLinear(scan, text, sizes([6_400, 204_800]), 8, what);
    });
  }
}
