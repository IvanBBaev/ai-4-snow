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

// FIX-224: in a script only the text scan judges, a record the helper makes through an alias, a destructuring or a
// string key gets its table's own rules, CORR-UPDATE-UNLOADED and the window check, as its `A4S.table(…)` neighbour
// does where the helper may not be the wrapper's; its write stays one on a table the scan cannot resolve too.
const HELPER_FORMS = [
  ["an alias", "var kgfixApi = A4S;\n", (table) => `kgfixApi.table('${table}')`],
  ["a destructuring", "var { table } = A4S;\n", (table) => `table('${table}')`],
  ["a string key", "", (table) => `A4S['table']('${table}')`],
  ["a string key on an alias", "var kgfixApi = A4S;\n", (table) => `kgfixApi["table"]('${table}')`],
  ["a template key", "", (table) => `A4S[\`table\`]('${table}')`],
];
/** The neighbour: `A4S.table(…)` where the script hands `A4S` out as the form does. */
const neighbourOf = (before) => (before === "" ? "var kgfixHand = A4S;\n" : before);
const direct = (table) => `A4S.table('${table}')`;
const HELPER_CASES = [
  ["a full scan of a huge table", (make) => `var g = ${make("syslog")};\ng.query();\nwhile (g.next()) {}`, ["PERF-HUGE-TABLE"], []],
  [
    "a scan of a huge table with a window",
    (make) => `var g = ${make("syslog")};\ng.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));\ng.query();\nwhile (g.next()) {}`,
    [],
    ["PERF-HUGE-TABLE"],
  ],
  [
    "an update of a record nothing loads",
    (make) => `var g = ${make("incident")};\ng.setValue('short_description', 'x');\ng.update();`,
    ["CORR-UPDATE-UNLOADED"],
    [],
  ],
  ["an update in place of a record nothing loads", (make) => `${make("incident")}.update();`, ["CORR-UPDATE-UNLOADED"], []],
  ["a bulk delete in place on a role table", (make) => `${make("sys_user_has_role")}.deleteMultiple();`, ["WRITE-SECURITY-TABLE"], []],
];
for (const [form, before, make] of HELPER_FORMS) {
  for (const [what, script, has, lacks] of HELPER_CASES) {
    test(`text scan: ${what} through the helper by ${form} is judged as through A4S.table (FIX-224)`, () => {
      const viaForm = rules(before + script(make));
      const viaDirect = rules(neighbourOf(before) + script(direct));
      for (const rule of has) {
        assert.ok(viaDirect.has(rule), `the neighbour lacks ${rule}`);
        assert.ok(viaForm.has(rule), `${rule} not reported; got ${[...viaForm].join(", ")}`);
      }
      for (const rule of lacks) {
        assert.ok(!viaDirect.has(rule), `the neighbour has ${rule}`);
        assert.ok(!viaForm.has(rule), `${rule} reported`);
      }
    });
  }
}

test("text scan: a role table's write on a variable the helper's form gives gets its table's rule beside the unresolved table (FIX-224)", () => {
  for (const [form, before, make] of HELPER_FORMS) {
    // A script with a pattern ties no variable (`isPlain`), its neighbour's neither: the destructuring is checked in place above.
    if (form === "a destructuring") continue;
    const script = (head, m) => `${head}var g = ${m("sys_user_has_role")};\ng.initialize();\ng.insert();`;
    const viaForm = rules(script(before, make));
    assert.ok(rules(script(neighbourOf(before), direct)).has("WRITE-SECURITY-TABLE"), form);
    assert.ok(viaForm.has("WRITE-SECURITY-TABLE"), `${form}: got ${[...viaForm].join(", ")}`);
    assert.ok(viaForm.has("WRITE-UNRESOLVED-TABLE"), `${form}: the helper may not be the wrapper's`);
  }
});

test("text scan: a form the scan cannot tie, or a member named table where A4S stays in sight, keeps today's refusal (FIX-224)", () => {
  for (const script of [
    "var kgfixT = A4S.table;\nvar g = kgfixT('sys_user_has_role');\ng.insert();",
    "var { table: kgfixT } = A4S;\nkgfixT('sys_user_has_role').deleteMultiple();",
    "var kgfixOwn = { table: function (n) { return n; } };\nvar g = kgfixOwn.table('sys_user_has_role');\ng.insert();",
  ]) {
    const found = rules(script);
    assert.ok(found.has("WRITE-UNRESOLVED-TABLE"), script);
    assert.ok(!found.has("WRITE-SECURITY-TABLE"), script);
  }
  const windowed = "var kgfixT = A4S.table;\nvar g = kgfixT('syslog');\ng.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));\ng.query();";
  refused(windowed, "PERF-HUGE-TABLE");
  assert.ok(!rules("var kgfixOwn = { table: function (n) { return n; } };\nkgfixOwn.table('incident').update();").has("CORR-UPDATE-UNLOADED"));
});

test("text scan: the never rows read a record the helper's form gives as one whose table the scan cannot tell (FIX-224)", () => {
  // Tied to `incident`, the record would be none of a control's named ones; the form may give any record.
  for (const [form, before, make] of HELPER_FORMS.filter(([form]) => form !== "a destructuring")) {
    const script = `${before}var g = ${make("incident")};\ng.get('kgfix');\ng.deleteRecord();\nvar kgfixRole = 'sys_user_has_role';`;
    assert.ok(rules(script).has("NEVER-CONTROL"), form);
  }
});

test("text scan: the helper's forms stay linear (FIX-224)", () => {
  const sizes = UNDER_COVERAGE ? [3_000, 6_000] : [6_000, 96_000];
  for (const [what, unit] of [
    ["alias calls", "var g = kgfixApi.table('incident'); g.update(); "],
    ["key calls", "A4S['table']('syslog').query(); "],
    ["destructured calls", "table('x').update(); "],
  ]) {
    const repeat = (size) => `${PREFIX}var kgfixApi = A4S;\n${unit.repeat(Math.ceil(size / unit.length))}`;
    assertLinear((text) => fallbackFindings(createSource(text)), repeat, sizes, 8, what);
  }
});

test("text scan: a call by another key in brackets stays untied, and a window on a table function of the script's own keeps PERF-HUGE-TABLE (FIX-224 review rounds 1 to 3)", () => {
  for (const script of [
    "var q = new GlideQuery('incident');\nq['where']('active', true).deleteMultiple();",
    "var kgfixApi = A4S;\nvar q = new GlideQuery('incident');\nq['where']('active', true).updateMultiple({ state: 7 });",
  ])
    refused(script, "WRITE-UNRESOLVED-TABLE");
  const windowed = (make) => `var g = ${make};\ng.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));\ng.query();`;
  for (const own of [
    "var kgfixApi = A4S;\nvar kgfixOwn = { table: function (n) { var r = new GlideRecord(n); r.query(); return r; } };\n",
    "var kgfixApi = A4S;\nfunction table(n) { var r = new GlideRecord(n); r.query(); return r; }\n",
    "var kgfixApi = A4S;\nkgfixApi.table = function (n) { return n; };\n",
    "var kgfixApi = A4S;\nObject.defineProperty(kgfixOwn, 'table', { value: kgfixScan });\n",
  ])
    refused(own + windowed("kgfixOwn.table('syslog')"), "PERF-HUGE-TABLE");
  // Review round 2: the window check takes only `A4S`, an alias whose every write is `A4S` and the name `var { table } = A4S`
  // binds, and none where the script may give `table` a value of its own.
  const scans = "var r = new GlideRecord(n); r.query(); return r;";
  for (const [head, call] of [
    [`var kgfixApi = A4S;\nvar kgfixOwn = { [\`table\`]: function (n) { ${scans} } };\n`, "kgfixOwn.table('syslog')"],
    [`var kgfixApi = A4S;\nkgfixApi['tab' + 'le'] = function (n) { ${scans} };\n`, "kgfixApi.table('syslog')"],
    [`var kgfixApi = A4S;\nkgfixApi.table ??= function (n) { ${scans} };\n`, "kgfixApi.table('syslog')"],
    [`var kgfixApi = A4S;\nvar [table] = [function (n) { ${scans} }];\n`, "table('syslog')"],
    [`var { table } = A4S;\nfunction kgfixRun(table) { return 1; }\n`, "table('syslog')"],
    [`var { table } = A4S;\ntry { kgfixX(); } catch (table) {}\n`, "table('syslog')"],
    [`var { table } = A4S;\nfor (var table of kgfixFns) {}\n`, "table('syslog')"],
    [`var { table } = A4S;\nvar kgfixO = { table(n = String(1)) { ${scans} } };\n`, "table('syslog')"],
    [`var kgfixApi = A4S;\nkgfixApi = kgfixOther;\n`, "kgfixApi.table('syslog')"],
    // Review round 3: a pattern whose value is more than `A4S`, and a key a template's hole may spell.
    [`var kgfixO = { table: function (n) { ${scans} } };\nvar { table } = A4S ? kgfixO : A4S;\n`, "table('syslog')"],
    [`var kgfixO = { table: function (n) { ${scans} } };\nvar { table } = A4S && kgfixO;\n`, "table('syslog')"],
    [`var { table } = A4S.kgfixLib;\n`, "table('syslog')"],
    [`var kgfixApi = A4S;\nvar kgfixO = { [\`\${'ta'}ble\`]: function (n) { ${scans} } };\n`, "kgfixO.table('syslog')"],
  ])
    refused(head + windowed(call), "PERF-HUGE-TABLE");
  for (const [head, call] of [
    ["var kgfixApi = A4S;\n", "kgfixApi.table('syslog')"],
    ["var kgfixApi = A4S;\n", "kgfixApi['table']('syslog')"],
    ["var { table } = A4S;\n", "table('syslog')"],
    ["var { table } = A4S, kgfixN = 1;\n", "table('syslog')"],
  ])
    assert.ok(!rules(head + windowed(call)).has("PERF-HUGE-TABLE"), call);
});
