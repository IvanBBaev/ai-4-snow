// The bypass suite's FIX-112 cases, part 1 of 2: the section's own tests and every other row of each of its tables,
// from the first (FIX-222 moved them out of test/analyzer/bypass.test.js byte-identically, but for the loop over the
// tables, so that each file stays well under the per-file timeout). bypass-cannot-exclude-2.test.js runs the other
// rows and the check of the tables; test/split-parts.test.js checks that each row runs once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { RULE_CATALOG, judgeScript } from "../../build/analyzer/verdict.js";
import { NEVER_RULES } from "../../build/never/index.js";
import { analyze, flags, RHINO_LINE, WALK_CRASH } from "../support/bypass.mjs";
import { assertCannotExclude, SWITCH, BOUNDS_WRITE, NESTED_PAST_THE_STACK, CANNOT_EXCLUDE_TABLES, half } from "../support/cannot-exclude.mjs";

// ---------------------------------------------------------------------------------------
// FIX-112: what the analysis cannot complete or resolve is refused on every profile. When the walk
// or the text scan cannot complete (a stack it overflows, a bound it reaches) or cannot resolve a
// name a never-list row may match (a method name built at run time, a member read by reflection, a
// table argument past a limit, an operand the scan stops reading), the never list cannot be
// excluded: the run is refused on every profile, and no flag sends it, not --force, --write,
// --allow or --allow-protected. One table of cases per path, each judged as a run is under every
// flag set on both profiles; a later finding of this kind is a new case of a table. Inert rows
// (OD-64): fictional names, and an undefined call first.

test("the walk fails on the bypass suite's padding, so the scan judges the rows built on it", () => {
  const rules = analyze(`${WALK_CRASH}return 1;`).map((f) => f.rule);
  assert.ok(rules.includes("ANALYZER-INTERNAL"), rules.join(", "));
});

for (const [path, cases, raw] of CANNOT_EXCLUDE_TABLES) {
  for (const [how, script, expected] of half(cases, 1)) {
    test(`what the analysis cannot complete or resolve is refused on every profile: ${path}, ${how}`, () => assertCannotExclude(script, expected, raw));
  }
}

test("what the analysis cannot complete or resolve is refused on every profile: code nested past the stack, beside a never-list write", () => {
  const scanned = analyze(NESTED_PAST_THE_STACK);
  assert.deepEqual(
    scanned.filter((f) => f.rule === "ANALYZER-INTERNAL").map((f) => [f.resolve, /text scan/.test(f.message)]),
    [["none", true]],
    "the parse and the scan fail",
  );
  assertCannotExclude(NESTED_PAST_THE_STACK, ["ANALYZER-INTERNAL"]);
  const judged = judgeScript(NESTED_PAST_THE_STACK, { flags: flags(), context: { protected: false }, all: true });
  assert.ok(
    judged.findings.some((f) => f.rule === "ES-SYNTAX"),
    "the parse fails as well",
  );
});

// The neighbours, judged with the flags their own findings need: no finding of the class, and no
// block that neither a flag nor a change of the script resolves (B-036's and FIX-088's are their
// own). Data enumerated, a for-in key's member read as data, a reflective read of a name no row
// matches, an unlisted property inside `with`, and tables chosen among unlisted names past the old
// limits. On both paths where both read them (the scan refuses any member by a name it cannot
// spell, FIX-041).
const CANNOT_EXCLUDE_NEIGHBOURS = [
  ["the values of an object literal", "return Object.values({ a: 1, b: 2 }).length;", true],
  ["the values of JSON.parse's result", "return Object.values(JSON.parse(kgfixText)).length;", true],
  [
    "a for-in key's member read as data",
    "var kgfixRow = JSON.parse(kgfixText); var kgfixOut = []; for (var k in kgfixRow) kgfixOut.push(kgfixRow[k]); return kgfixOut;",
    false,
  ],
  [
    "a for-in key's member of a value from code the analyzer does not see, taken into a variable and read as data",
    "var kgfixCfg = kgfixLib.config(); var kgfixOut = []; for (var k in kgfixCfg) { var kgfixV = kgfixCfg[k]; kgfixOut.push(k + '=' + kgfixV); } return kgfixOut;",
    false,
  ],
  // Parsed only: the scan refuses any reflective read of gs as a property write it cannot follow (FIX-048).
  ["a member of gs read by reflection under a literal name that no row matches", "return Reflect.get(gs, 'getUserID')();", false],
  [
    "a function the script's own function returns, given two values",
    "function kgfixAdd(a) { return function (b, c) { return a + b + c; }; } return kgfixAdd(1)(2, 3);",
    true,
  ],
  ["an unlisted property by set() by its bare name inside with (GlideProperties)", "with (GlideProperties) { set('x_kg.flag', 'x'); }", true],
  // A table chosen among unlisted names, past the old limits too: the grammar spells each (FIX-065).
  ["17 unlisted names chosen by ?:", `var t = ${Array.from({ length: 16 }, (_, i) => `kgfixC${i} ? 'x_kg_${i}' : `).join("")}'x_kg_z';${BOUNDS_WRITE}`, true],
  [
    "17 assignments of unlisted names",
    `var t = 'x_kg_0';${Array.from({ length: 16 }, (_, i) => ` if (kgfixC${i}) t = 'x_kg_${i + 1}';`).join("")}${BOUNDS_WRITE}`,
    true,
  ],
  [
    "an unlisted start, 9 variables deep",
    `var v1 = 'x_kg_' + kgfixTail;${Array.from({ length: 7 }, (_, i) => ` var v${i + 2} = v${i + 1};`).join("")} var t = v8;${BOUNDS_WRITE}`,
    true,
  ],
  ["an unlisted start, then an operand of 513 characters", `var t = 'x_kg_' + kgfixF('${"x".repeat(503)}');${BOUNDS_WRITE}`, true],
  [
    "an unlisted table name nested 199 levels deep, which the scan's reader reads",
    `var gr = new GlideRecord(${"(".repeat(199)}'x_kg_' + kgfixTail${")".repeat(199)}); gr.get(kgfixId); gr.deleteRecord();`,
    true,
  ],
  // FIX-285's neighbours: a record of an unlisted literal table given to a function as its receiver is a write
  // on that table, which its flags send; a `with` on a known object, or a scope member's name written there,
  // keeps its verdict.
  [
    "a record of an unlisted table given to a function as its receiver",
    "var gr = new GlideRecord('x_kg_task'); gr.get(kgfixId); kgfixRun.call(gr); Reflect.apply(kgfixRun, gr, []);",
    true,
  ],
  ["a with on a known object", "with (Math) {\n  gs.info(String(max(1, 2)));\n}\nwith (gs) {\n  info('x');\n}", true],
  ["a scope member's name written inside with on arguments", "function kgfixSet() {\n  with (arguments) {\n    caller = 1;\n  }\n}\nkgfixSet();", true],
  // FIX-285 review round 3's neighbours: a record of an unlisted table handed to code the analyzer does not see keeps
  // its verdict (the lead's call of 09:55, 2026-12-18); a listed table's record read through the script's own functions,
  // by their parameters and their returns, printed or converted, is followed there.
  [
    "a record of an unlisted table handed to code the analyzer does not see",
    "var gr = new GlideRecord('x_kg_task'); gr.get(kgfixId); kgfixLib.keep(gr); kgfixLib.keep(new Set([gr])); kgfixLib.keep(function () { return gr; });",
    true,
  ],
  [
    "a record of a listed table read through the script's own functions, printed and converted",
    "var gr = new GlideRecord('sys_audit'); gr.addQuery('tablename', kgfixTable); gr.query(); function kgfixOpen(r) { return r; } function kgfixShow(r) { gs.info(r.getValue('tablename')); } kgfixShow(kgfixOpen(gr)); gs.info(JSON.stringify(gr)); gs.info(gr);",
    true,
  ],
  // FIX-285 step 3's neighbours, other code's list: a list the script fills only with its own lists keeps its elements,
  // also once reordered (review round 1).
  [
    "a list of the script's own lists, the name pushed into its element",
    "var p = new GlideRecord('sys_user_preference'); p.initialize(); p.name = 'x_kg.pref'; var own = [[]]; own.push([]); own[0].push(p.name); p.insert();",
    false,
  ],
  [
    "a list of the script's own lists reordered, the name pushed into its element",
    "var p = new GlideRecord('sys_user_preference'); p.initialize(); p.name = 'x_kg.pref'; var own = [[]]; own.push([]); own.reverse(); own.sort(); own[0].push(p.name); p.insert();",
    false,
  ],
];

// On a --raw run a member by a name the analyzer cannot read is each switch method, unless it is
// only printed: a whole argument of a gs log call is data (FIX-048's raw neighbour), on both paths.
test("what the analysis cannot complete or resolve is refused on every profile: on a --raw run, a member it only prints passes", () => {
  const raw = (text) => judgeScript(text, { flags: flags({ write: true, reason: "x" }), context: { protected: false }, all: true, raw: true });
  for (const prefix of ["", RHINO_LINE]) {
    const printed = raw(`${prefix}gs.info(kgfixRow[kgfixKey]); gs.warn('x', kgfixRow[kgfixKey], 1);`);
    assert.deepEqual(
      printed.findings.filter((f) => f.never).map((f) => f.rule),
      [],
      `${prefix}printed`,
    );
    for (const script of [
      "var kgfixF = kgfixRow[kgfixKey]; gs.info(kgfixF);",
      "gs.info(kgfixRow[kgfixKey]('x'));",
      "kgfixLog.info(kgfixRow[kgfixKey]);",
      "this.gs = kgfixLog; gs.info(kgfixRow[kgfixKey]);",
    ]) {
      assert.ok(
        raw(`${prefix}${script}`).findings.some((f) => f.rule === SWITCH && f.never),
        `${prefix}${script}`,
      );
    }
  }
});

for (const [how, script, scanned] of CANNOT_EXCLUDE_NEIGHBOURS) {
  test(`what the analysis cannot complete or resolve is refused on every profile: a neighbour passes, ${how}`, () => {
    for (const text of scanned ? [script, `${RHINO_LINE}${script}`] : [script]) {
      const found = judgeScript(text, { flags: flags(), context: { protected: false }, all: true }).findings.map((f) => f.rule);
      const allow = [...new Set(found)].filter((rule) => RULE_CATALOG.get(rule)?.tier === "X" && !NEVER_RULES.has(rule));
      const verdict = judgeScript(text, { flags: flags({ write: true, force: true, reason: "x", allow }), context: { protected: false }, all: true });
      // FIX-159's refusal of a write on a table the run's parameters do not name is its own: no finding
      // of this class, and a change of the script resolves it (a table named as a literal, or a --file).
      const refusals = verdict.findings.filter(
        (f) =>
          f.never ||
          f.rule === "ANALYZER-INTERNAL" ||
          f.rule === "META-WRAPPER-INTERNAL" ||
          (f.action === "block" && f.resolve === "none" && f.rule !== "WRITE-UNRESOLVED-TABLE"),
      );
      assert.deepEqual(
        refusals.map((f) => f.rule),
        [],
        text,
      );
    }
  });
}
