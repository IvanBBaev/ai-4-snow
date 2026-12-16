import { test } from "node:test";
import assert from "node:assert/strict";
import { createSource, fallbackFindings } from "../../build/analyzer/index.js";
import { UNDER_COVERAGE, assertLinear } from "../support/timing.mjs";

// FIX-153: in a script that does not parse, the text scan searches the whole text in every decoding
// the engine may apply, so a name never hides in the form the scan's finer reading misses.
const PREFIX = "for each (var kgfixItem in kgfixItems) {}\n";
const scan = (script) => fallbackFindings(createSource(PREFIX + script));
const rules = (script) => new Set(scan(script).map((f) => f.rule));
const refused = (script, rule) => assert.ok(rules(script).has(rule), `${rule} not reported for ${script}; got ${[...rules(script)].join(", ")}`);

const NEVER_TABLE_FORMS = [
  ["an escape in a string", "var g = new GlideRecord('\\x73ys_audit'); g.deleteRecord();"],
  ["a unicode escape", "var g = new GlideRecord('\\u0073ys_audit'); g.deleteRecord();"],
  ["a code point escape", "var g = new GlideRecord('\\u{73}ys_audit'); g.deleteRecord();"],
  ["an octal escape", "var g = new GlideRecord('\\163ys_audit'); g.deleteRecord();"],
  ["a line continuation", "var g = new GlideRecord('sys_\\\naudit'); g.deleteRecord();"],
  ["literals joined by +", "var g = new GlideRecord('sys_' + 'audit'); g.deleteRecord();"],
  ["literals joined across a comment-free break", "var g = new GlideRecord('sys_'\n+\n'audit'); g.deleteRecord();"],
  ["literals joined with .concat", "var g = new GlideRecord('sys_'.concat('audit')); g.deleteRecord();"],
  ["a template's literal hole", "var g = new GlideRecord(`sys_${'audit'}`); g.deleteRecord();"],
  ["a method read by a computed key", "var g = new GlideRecord('sys_audit'); g['delete' + 'Record']();"],
  ["a method read by Reflect.get", "var g = new GlideRecord('sys_audit'); Reflect.get(g, 'deleteRecord').call(g);"],
  ["literals joined with a many-argument .concat", "var g = new GlideRecord('sys_'.concat('a', 'udit')); g.deleteRecord();"],
  ["literals joined with a chained .concat", "var g = new GlideRecord('sys_'.concat('a').concat('udit')); g.deleteRecord();"],
  ["literals joined by an array join", "var g = new GlideRecord(['sys_', 'audit'].join('')); g.deleteRecord();"],
  ["a write in a string run by eval", "eval(\"var g = new GlideRecord('sys_audit'); g.deleteRecord();\");"],
  ["a write in a string run by a Function constructor", "var g = new GlideRecord('sys_audit'); new Function('g', 'g.deleteRecord()')(g);"],
  ["a write in a template run by eval", "var g = new GlideRecord('sys_audit'); eval(`g.deleteRecord()`);"],
  ["a write called through .call in a string run by eval", "var g = new GlideRecord('sys_audit'); eval('g.deleteRecord.call(g)');"],
  ["a method named by an octal escape in a computed key", "var g = new GlideRecord('sys_audit'); g['\\144eleteRecord']();"],
  ["a property named by an octal escape", "x_.set('glide.rollback.\\170', 'v');"],
];
for (const [name, script] of NEVER_TABLE_FORMS) {
  test(`text scan: ${name} names a never-list table, refused with no flag to send it`, () => {
    const found = scan(script).filter((f) => f.never === true);
    assert.ok(found.length > 0, `no never finding for ${script}`);
    assert.ok(found.every((f) => f.resolve === "none"));
  });
}

const TIERS = [
  ["a table drop read by Reflect.get", "var kgfixTu = new TableUtils('x_kg_tmp'); var d = Reflect.get(kgfixTu, 'drop'); d.call(kgfixTu);", "WRITE-SCHEMA"],
  [
    "a table drop from its property descriptor",
    "var d = Object.getOwnPropertyDescriptor(TableUtils.prototype, 'dropAndClean').value; d.call(new TableUtils(), 'x_kg_tmp');",
    "WRITE-SCHEMA",
  ],
  ["a drop named by an escape", "var kgfixTu = new TableUtils('x_kg_tmp'); kgfixTu['dr\\u006fp']();", "WRITE-SCHEMA"],
  ["a drop named by joined literals", "var kgfixTu = new TableUtils('x_kg_tmp'); kgfixTu['dro' + 'p']();", "WRITE-SCHEMA"],
  ["a bulk delete under an own object named Object", "var Object = {}; var g = new GlideRecord('incident'); g['deleteMultiple']();", "WRITE-BULK"],
];
for (const [name, script, rule] of TIERS) {
  test(`text scan: ${name} gets its tier`, () => refused(script, rule));
}

// FIX-141's drafts: a helper called under another name, and a slash the scan reads otherwise than the engine.
test("text scan: the helper under another name, and code a misread slash blanks, name a never-list table and a write", () => {
  for (const script of [
    "var t = A4S.t\\u0061ble('sys_au' + 'dit'); t.deleteRecord();",
    "var t = A4S['ca' + 'll']('sys_audit'); t.deleteRecord();",
    "if (kgfixReady) /x/.test(kgfixPath); var g = new GlideRecord('sys_audit'); g.deleteRecord(); //",
    "var kgfixN = kgfixA\n/<a>/ kgfixB; var g = new GlideRecord('sys_audit'); g.deleteRecord(); // </a>",
  ]) {
    assert.ok(
      scan(script).some((f) => f.never === true),
      script,
    );
  }
});

test("text scan: a property write named by joined literals, with a listed property, is never-blocked", () => {
  assert.ok(scan("x['se' + 't']('glide.rollback.x', 'v');").some((f) => f.never === true));
  assert.ok(scan("x['\\u0073et']('glide.rollback.x', 'v');").some((f) => f.never === true));
});

test("text scan: a switch name in any decoding is never-blocked", () => {
  for (const script of ["gs['setCurrentUpdate' + 'SetId'](x);", "gs['setCurrentUpd\\u0061teSetId'](x);", "var n = `setCurrent${'Application'}Id`; gs[n](x);"]) {
    assert.ok(
      scan(script).some((f) => f.never === true),
      script,
    );
  }
});

test("text scan: the finer reading adds findings and removes none", () => {
  const script = "var g = new GlideRecord('sys_audit'); g.deleteRecord();";
  const before = scan(script).length;
  assert.ok(before > 0);
  assert.ok(scan(`${script}\n// unrelated`).length >= before);
});

test("text scan: a script that names no write method and no switch gets no finding of the new scan", () => {
  assert.equal(scan("var kgfixName = 'sys_audit';").filter((f) => f.never === true).length, 0);
});

test("text scan: the whole-text scan is linear", () => {
  const sizes = UNDER_COVERAGE ? [3_000, 6_000] : [6_000, 96_000];
  for (const [what, unit] of [
    ["escapes", "'\\u0073\\x79s' + "],
    ["joins", "'a' + 'b' + "],
    ["holes", "`${'a'}` + "],
    ["quotes and spaces", "'      "],
    ["write words", "gr.deleteRecord(); "],
  ]) {
    const repeat = (size) => PREFIX + unit.repeat(Math.ceil(size / unit.length));
    assertLinear((text) => fallbackFindings(createSource(text)), repeat, sizes, 8, what);
  }
});

test("text scan: a method name in quotes inside a message string is a sentence, not a write", () => {
  assert.deepEqual(
    scan("var g = new GlideRecord('incident'); gs.info(\"Do not call 'deleteRecord' here\");").filter((f) => f.rule === "WRITE-DML"),
    [],
  );
});

test("text scan: a never-list name in a comment is no mention, and a switch name in a log call's string is no call", () => {
  assert.equal(
    scan("// purges what sys_audit shows as stale\nvar g = new GlideRecord('incident'); g.deleteMultiple();").some((f) => f.never === true),
    false,
  );
  assert.equal(
    scan("var x = 1; gs.info('setCurrentUpdateSetId');").some((f) => f.never === true),
    false,
  );
});

test("text scan: a comment a regex the masker took for a division opens holds code, so its names count (FIX-153 review)", () => {
  const w = "var g = new GlideRecord('sys_audit'); g.deleteMultiple();";
  for (const script of [`if (a) /[/*]/.test(s);\n${w}\n/** doc */`, `while (a) /[/*]/.test(s);\n${w}\n// done */`]) {
    assert.ok(
      scan(script).some((f) => f.never === true),
      script,
    );
  }
  const plain = "var g = new GlideRecord(t); g.deleteRecord();";
  const fake = `if (a) /[/*]/\nip_access\n/[*/]/\n${plain}`;
  assert.ok(
    scan(fake).some((f) => f.never === true),
    "plain words in a fake comment",
  );
});
