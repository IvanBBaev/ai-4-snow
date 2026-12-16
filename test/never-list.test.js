// The never list (B-019; OD-42 D6, OD-53 I4-U3, OD-66 E6-Q12): one versioned data file,
// src/never/never-v1.json, that every place enforcing it loads. Each row, through each of its
// matchers, has a refused case and a passing neighbour at every registered place that applies it.
// A place registers in its own item (the analyzer and its text scan here; `before()` with B-034;
// the change set's and the frame's validators later): a row without a case for a registered place
// that applies it fails. The `calls` of a row of scope `frame` (B-035's `TableUtils.drop*`) need
// their cases once a place in a frame that applies them registers (B-947).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createSource, parseSource } from "../build/analyzer/index.js";
import { neverRule } from "../build/analyzer/rules/never.js";
import { MAX_FOLLOWED, preferenceRows } from "../build/analyzer/rules/property-rows.js";
import { analyzeScopes } from "../build/analyzer/scope.js";
import { judgeScript } from "../build/analyzer/verdict.js";
import { walk } from "../build/analyzer/walk.js";
import { neverCopy } from "../build/prelude/never.js";
import { assertLinear } from "./support/timing.mjs";
import {
  NEVER_LIST,
  NEVER_RULES,
  isNeverFieldTable,
  neverCallClasses,
  neverCallHit,
  neverClassCallHits,
  neverListProblems,
  neverNamesIn,
  neverPropertyHit,
  neverPropertyMayHit,
  neverPropertyMayStart,
  neverPropertyMentions,
  neverRows,
  neverRules,
  neverSpelledTableHits,
  neverTableHits,
  validateNeverList,
} from "../build/never/index.js";
import { UNKNOWN_NAME, UNREAD_NAME, propertyNameTest, spelledNameTest, textName } from "../build/analyzer/spelled.js";
import {
  BEFORE_CASES,
  CASES,
  FRAME,
  ORDINARY_WRITES,
  PLACES,
  READ_IDIOMS,
  RHINO,
  SCOPED_SHAPES,
  applies,
  assertRefused,
  contextOf,
  flagsOf,
  judge,
  table,
} from "./never-list-places.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(path.join(root, file), "utf8");

// ---------------------------------------------------------------------------------------
// Rows × places

/**
 * Refused by design (v4): a write the analyzer cannot tie to a table, in a script that spells a
 * listed table in a counted position. The finding is medium and `next` says how to let the
 * analyzer see the table.
 */
const REFUSED_BY_DESIGN = {
  "a returned summary": [
    "function close(r) {\n  r.setValue('state', 7);\n  r.update();\n}\nvar inc = new GlideRecord('incident');\nif (inc.get('abc')) close(inc);\nreturn 'closed; see sys_audit';",
    "NEVER-EVIDENCE",
  ],
  "a pushed list": [
    "var tables = [];\ntables.push('syslog');\nfunction close(r) {\n  r.setValue('state', 7);\n  r.update();\n}\nvar inc = new GlideRecord('incident');\nif (inc.get('abc')) close(inc);\nreturn tables;",
    "NEVER-EVIDENCE",
  ],
  "a JSON.stringify object": [
    "function close(r) {\n  r.setValue('state', 7);\n  r.update();\n}\nvar inc = new GlideRecord('incident');\nif (inc.get('abc')) close(inc);\nreturn JSON.stringify({ audit: 'sys_audit' });",
    "NEVER-EVIDENCE",
  ],
  "a GlideQuery update value": [
    "function close(r) {\n  r.update();\n}\nnew GlideQuery('x_acme_note').where('sys_id', 'abc').update({ source: 'sys_app' });\nvar inc = new GlideRecord('incident');\nif (inc.get('abc')) close(inc);",
    "NEVER-PLATFORM-APP",
  ],
  "an encoded-query value of a metadata read": [
    "var t = new GlideRecord('sys_db_object');\nt.addEncodedQuery('name=sys_audit');\nt.query();\nfunction close(r) {\n  r.setValue('state', 7);\n  r.update();\n}\nvar inc = new GlideRecord('incident');\nif (inc.get('abc')) close(inc);",
    "NEVER-EVIDENCE",
  ],
  "a listed record passed to a helper": [
    "function touch(r) {\n  r.update();\n}\nvar s = new GlideRecord('sys_scope');\nif (s.get('abc')) touch(s);",
    "NEVER-PLATFORM-APP",
  ],
  // The first argument of a class the analyzer does not know (a Class.create() class, a script
  // include) is a table argument: a partial name there counts.
  "a partial name given to a Class.create() class": [
    "var Cleaner = Class.create();\nCleaner.prototype = {\n  initialize: function (t) {\n    this.t = t;\n  },\n};\nvar c = new Cleaner('sys_' + gs.getUserName());\nfunction close(r) {\n  r.update();\n}\nvar inc = new GlideRecord('incident');\nif (inc.get('abc')) close(inc);",
    "NEVER-PLATFORM-APP",
  ],
  "a partial name given to a script include the catalogue does not know": [
    "var u = new CleanupUtil('sys_' + gs.getUserName());\nfunction close(r) {\n  r.update();\n}\nvar inc = new GlideRecord('incident');\nif (inc.get('abc')) close(inc);",
    "NEVER-PLATFORM-APP",
  ],
  "a write through an array of records beside a read of sys_scope": [
    "var rows = [];\nvar inc = new GlideRecord('incident');\ninc.addQuery('active', true);\ninc.setLimit(5);\ninc.query();\nwhile (inc.next()) rows.push(inc);\nrows.forEach(function (r) {\n  r.setValue('state', 7);\n  r.update();\n});\nvar s = new GlideRecord('sys_scope');\ns.addQuery('scope', 'x_acme_app');\ns.setLimit(1);\ns.query();\nreturn s.hasNext();",
    "NEVER-PLATFORM-APP",
  ],
  // FIX-062 review round 1: a read of the dictionary beside a helper's write of a record the
  // analyzer cannot type, which sets a field named at run time: the write may be the dictionary's.
  // Review round 2: so is a method chosen at run time anywhere in the script, on a value the analyzer cannot type.
  "a read of sys_dictionary beside a helper's write, and a method chosen at run time on a value the analyzer cannot type anywhere": [
    "var d = new GlideRecord('sys_dictionary');\nd.addQuery('name', 'x_kg_app_task');\nd.setLimit(50);\nd.query();\nfunction save(r) {\n  r.setValue('short_description', 'kgfix');\n  r.update();\n}\nfunction invoke(o, p) {\n  return o[p ? 'run' : 'stop']();\n}\nvar t = new GlideRecord('x_kg_app_task');\nif (t.get('kgfix1')) save(t);\ninvoke(A4S.params, true);",
    "NEVER-CONTROL",
  ],
  "a read of sys_dictionary beside a helper's write that sets a field named at run time": [
    "var d = new GlideRecord('sys_dictionary');\nd.addQuery('name', 'x_kg_app_task');\nd.setLimit(50);\nd.query();\nfunction save(r, f) {\n  r.setValue(f, 'kgfix');\n  r.update();\n}\nvar t = new GlideRecord('x_kg_app_task');\nif (t.get('kgfix1')) save(t, kgfixField);",
    "NEVER-CONTROL",
  ],
};

/** What the cases lack for the list and the places: one line per missing case. */
function missingCases(list, cases, places) {
  const problems = [];
  const ids = new Set();
  for (const row of list.rows) {
    for (const matcher of row.match) {
      ids.add(matcher.id);
      for (const [place, check] of Object.entries(places)) {
        if (!applies(row, matcher, check)) continue;
        const at = cases[matcher.id]?.[place];
        // A place that does not read the matcher needs no case, and one there would never run.
        if (check.applies && !check.applies(matcher)) {
          if (at) problems.push(`${row.id} ${matcher.id} × ${place}: cases at a place that does not read it`);
          continue;
        }
        if (!at?.refused?.length) problems.push(`${row.id} ${matcher.id} × ${place}: no refused case`);
        if (!at?.neighbour?.length) problems.push(`${row.id} ${matcher.id} × ${place}: no neighbour`);
      }
    }
  }
  for (const id of Object.keys(cases)) if (!ids.has(id)) problems.push(`${id}: cases for a matcher the list does not have`);
  return problems;
}

test("every row × every registered place has a refused case and a passing neighbour; a missing one fails", () => {
  assert.deepEqual(missingCases(NEVER_LIST, CASES, PLACES), []);
  // A table matcher needs a case at every place; a call-only one (B-259) none at before().
  const plantedRow = {
    id: "NEVER-PLANTED",
    rule: "NEVER-PLANTED",
    match: [
      { id: "planted", tables: ["x_kg_planted"], ops: ["insert"] },
      { id: "planted-call", calls: ["x_kg_planted.run"] },
    ],
  };
  const planted = { ...NEVER_LIST, rows: [...NEVER_LIST.rows, plantedRow] };
  assert.deepEqual(missingCases(planted, CASES, PLACES), [
    "NEVER-PLANTED planted × analyzer: no refused case",
    "NEVER-PLANTED planted × analyzer: no neighbour",
    "NEVER-PLANTED planted × fallback: no refused case",
    "NEVER-PLANTED planted × fallback: no neighbour",
    "NEVER-PLANTED planted × before: no refused case",
    "NEVER-PLANTED planted × before: no neighbour",
    "NEVER-PLANTED planted-call × analyzer: no refused case",
    "NEVER-PLANTED planted-call × analyzer: no neighbour",
    "NEVER-PLANTED planted-call × fallback: no refused case",
    "NEVER-PLANTED planted-call × fallback: no neighbour",
  ]);
  // A case at before() for a matcher it does not read would never run: it fails the check too.
  const deadCases = { refused: [table("sys_update_set", ["insert"])], neighbour: [table("x_kg_rows", ["insert"])] };
  assert.deepEqual(missingCases(NEVER_LIST, { ...CASES, "switch-update-set": { ...CASES["switch-update-set"], before: deadCases } }, PLACES), [
    "WRITE-UPDATESET-SWITCH switch-update-set × before: cases at a place that does not read it",
  ]);
  const { "table-access": _dropped, ...fewer } = CASES;
  assert.deepEqual(missingCases(NEVER_LIST, fewer, PLACES), [
    "NEVER-TABLE-ACCESS table-access × analyzer: no refused case",
    "NEVER-TABLE-ACCESS table-access × analyzer: no neighbour",
    "NEVER-TABLE-ACCESS table-access × fallback: no refused case",
    "NEVER-TABLE-ACCESS table-access × fallback: no neighbour",
    "NEVER-TABLE-ACCESS table-access × before: no refused case",
    "NEVER-TABLE-ACCESS table-access × before: no neighbour",
  ]);
  const { fallback: _scan, ...analyzerOnly } = CASES["control-mfa"];
  assert.deepEqual(missingCases(NEVER_LIST, { ...CASES, "control-mfa": analyzerOnly }, PLACES), [
    "NEVER-CONTROL control-mfa × fallback: no refused case",
    "NEVER-CONTROL control-mfa × fallback: no neighbour",
  ]);
  // B-034: the before() place registers like the others; a matcher without its cases fails.
  const { before: _before, ...withoutBefore } = CASES["control-audit"];
  assert.deepEqual(missingCases(NEVER_LIST, { ...CASES, "control-audit": withoutBefore }, PLACES), [
    "NEVER-CONTROL control-audit × before: no refused case",
    "NEVER-CONTROL control-audit × before: no neighbour",
  ]);
  // A place in a frame that applies every row and every kind (B-947's) needs its cases for each.
  const inFrame = { ...PLACES, frame: { ...PLACES.analyzer, frameCalls: true } };
  assert.deepEqual(missingCases(NEVER_LIST, CASES, inFrame).length, 2 * NEVER_LIST.rows.flatMap((row) => row.match).length);
  // B-035: a frame row's calls need no case at the places registered today, which do not apply them,
  // and both at a place in a frame that does.
  assert.ok(NEVER_LIST.rows.some((row) => row.scope === "frame" && row.match.some((matcher) => matcher.calls)));
  assert.deepEqual(
    missingCases(NEVER_LIST, CASES, inFrame).filter((line) => line.startsWith("NEVER-TABLEUTILS-DROP ")),
    ["NEVER-TABLEUTILS-DROP tableutils-drop × frame: no refused case", "NEVER-TABLEUTILS-DROP tableutils-drop × frame: no neighbour"],
  );
  assert.deepEqual(missingCases(NEVER_LIST, { ...CASES, stale: {} }, PLACES), ["stale: cases for a matcher the list does not have"]);
});

for (const row of NEVER_LIST.rows) {
  for (const matcher of row.match) {
    for (const [place, check] of Object.entries(PLACES)) {
      if (!applies(row, matcher, check)) continue;
      if (check.applies && !check.applies(matcher)) continue;
      test(`${row.id} (${matcher.id}) at the ${place}: refused, and its neighbour passes`, () => {
        const cases = CASES[matcher.id][place];
        for (const script of cases.refused) check.refuses(row, script);
        for (const script of cases.neighbour) check.passes(row, script);
      });
    }
  }
}

test("realistic scoped-app shapes are no never refusal and run read-only: a namespace's class or constant handed on (B-259 review round 8)", () => {
  assert.equal(SCOPED_SHAPES.length, 14);
  for (const [name, script] of SCOPED_SHAPES) {
    for (const context of [{ protected: false }, { protected: true }]) {
      const verdict = judge(script, {}, context);
      assert.deepEqual(
        verdict.findings.filter((f) => f.never).map((f) => `${f.rule}@${f.line}`),
        [],
        `${name} (${context.protected ? "protected" : "unprotected"})`,
      );
      if (!context.protected) assert.ok(verdict.decision === "pass" || verdict.decision === "warn", `${name}: ${verdict.decision}`);
    }
  }
});

// B-259 at B-034's seam: before() reads no matcher without tables or properties. The copy carries
// each, and a run whose targets name what they cover, beside every neighbour of the place, runs.
test("before() leaves every matcher without tables or properties alone: the copy carries it, and the run runs", () => {
  const everywhere = NEVER_LIST.rows.filter((row) => row.scope === "everywhere");
  const alone = everywhere.flatMap((row) => row.match.filter((matcher) => !PLACES.before.applies(matcher)).map((matcher) => ({ row, matcher })));
  assert.deepEqual(
    alone.map(({ matcher }) => matcher.id),
    ["switch-update-set", "switch-application", "switch-preferences", "update-set-api", "update-set-classes"],
  );
  const copied = new Map(neverCopy().rows.map((row) => [row.id, row.match]));
  for (const { row, matcher } of alone) {
    const { source: _source, verified: _verified, ...held } = matcher;
    assert.deepEqual(
      copied.get(row.id)?.find((m) => m.id === matcher.id),
      held,
      `the copy carries ${matcher.id}`,
    );
  }
  const neighbours = Object.values(BEFORE_CASES).flatMap((cases) => cases.neighbour);
  PLACES.before.passes(undefined, {
    tables: [...neighbours.flatMap((t) => t.tables), { table: "sys_user_preference", ops: ["insert", "update", "delete"] }],
    properties: [...neighbours.flatMap((t) => t.properties), "sys_update_set", "apps.current_app", "updateSetForScope.x_kg_app"],
  });
});

// ---------------------------------------------------------------------------------------
// The data file

test("the shipped list is valid, at version 6, frozen, and its rows are the nine the story spec names: seven everywhere, two inside a frame", () => {
  assert.deepEqual(neverListProblems(JSON.parse(read("src/never/never-v1.json"))), []);
  assert.equal(NEVER_LIST.version, 6);
  const ids = [
    "WRITE-POLICY-PROPERTY",
    "NEVER-EVIDENCE",
    "NEVER-CONTROL",
    "NEVER-PLATFORM-APP",
    "NEVER-TABLE-ACCESS",
    "WRITE-UPDATESET-SWITCH",
    "WRITE-UPDATESET-LIFECYCLE",
  ];
  assert.deepEqual(
    NEVER_LIST.rows.map((row) => `${row.scope} ${row.id}`),
    [...ids.map((id) => `everywhere ${id}`), "frame WRITE-UNRESOLVED-TABLE", "frame NEVER-TABLEUTILS-DROP"],
  );
  assert.ok(NEVER_LIST.rows.every((row) => row.rule === row.id));
  // Outside a frame no flag unlocks the seven; inside one, the frame's rows too (B-036, B-035).
  assert.deepEqual([...NEVER_RULES], ids);
  assert.deepEqual(
    neverRows().map((row) => row.id),
    ids,
  );
  assert.equal(neverRules(), NEVER_RULES);
  assert.deepEqual([...neverRules({ frame: true })], [...ids, "WRITE-UNRESOLVED-TABLE", "NEVER-TABLEUTILS-DROP"]);
  assert.deepEqual(neverRows({ frame: true }), NEVER_LIST.rows);
  assert.ok(Object.isFrozen(NEVER_LIST) && Object.isFrozen(NEVER_LIST.rows));
  for (const row of NEVER_LIST.rows) {
    assert.ok(Object.isFrozen(row) && Object.isFrozen(row.match), row.id);
    for (const matcher of row.match) {
      const names = matcher.tables ?? matcher.properties ?? matcher.calls ?? matcher.preferences ?? matcher.classWords ?? matcher.ops;
      assert.ok(Array.isArray(names) && Object.isFrozen(matcher) && Object.isFrozen(names), matcher.id);
    }
  }
  assert.throws(() => {
    NEVER_LIST.rows[1].match[0].tables.push("x");
  }, TypeError);
  assert.throws(() => {
    NEVER_LIST.rows.find((row) => row.id === "NEVER-TABLEUTILS-DROP").match[0].calls.push("x.y");
  }, TypeError);
});

test("an invalid list is refused whole, and each problem is named", () => {
  const good = JSON.parse(read("src/never/never-v1.json"));
  const problems = (edit) => {
    const copy = structuredClone(good);
    edit(copy);
    return neverListProblems(copy).join("\n");
  };
  const cases = [
    [(l) => (l.extra = 1), /^unknown key "extra"$/m],
    [(l) => (l.version = 0), /version must be a positive integer/],
    [(l) => (l.version = 1.5), /version must be a positive integer/],
    [(l) => (l.version = "1"), /version must be a positive integer/],
    [(l) => delete l.version, /version must be a positive integer/],
    [(l) => (l.rows = []), /rows must be a non-empty array/],
    [(l) => (l.rows[0].note = "x"), /rows\[0\]: unknown key "note"/],
    [(l) => (l.rows[0].scope = "anywhere"), /rows\[0\]\.scope must be one of everywhere, frame/],
    [(l) => (l.rows[1].id = l.rows[0].id), /rows\[1\]\.id WRITE-POLICY-PROPERTY is a duplicate/],
    [(l) => (l.rows[1].id = "never-evidence"), /rows\[1\]\.id must be a rule ID/],
    [(l) => (l.rows[1].rule = "NEVER"), /rows\[1\]\.rule must be a rule ID/],
    [(l) => (l.rows[1].source = " "), /rows\[1\]\.source must be a non-empty string/],
    [(l) => (l.rows[1].match = []), /rows\[1\]\.match must be a non-empty array/],
    [(l) => (l.rows[1].verified = false), /rows\[1\]\.verified must be true: a row is verified exactly when each of its matchers is/],
    [(l) => (l.rows[2].verified = true), /rows\[2\]\.verified must be false/],
    [(l) => (l.rows[1].match[0].note = "x"), /rows\[1\]\.match\[0\]: unknown key "note"/],
    [(l) => (l.rows[1].match[1].id = "evidence-change"), /rows\[1\]\.match\[1\]\.id evidence-change is a duplicate/],
    [(l) => (l.rows[1].match[0].id = "Evidence"), /rows\[1\]\.match\[0\]\.id must be a kebab-case id/],
    [(l) => (l.rows[1].match[0].verified = "yes"), /rows\[1\]\.match\[0\]\.verified must be true or false/],
    [(l) => (l.rows[1].match[0].ops = ["truncate"]), /ops\[0\] "truncate" must be one of insert, update, delete/],
    [(l) => (l.rows[1].match[0].ops = []), /rows\[1\]\.match\[0\]\.ops must be a non-empty array/],
    [(l) => (l.rows[1].match[0].ops = ["update", "update"]), /ops\[1\] "update" is a duplicate/],
    [(l) => (l.rows[1].match[0].tables = []), /tables must be a non-empty array/],
    [(l) => (l.rows[1].match[0].tables[0] = "SYS_AUDIT"), /tables\[0\] "SYS_AUDIT" is not lower case/],
    [(l) => (l.rows[1].match[0].tables[0] = "sys_*_audit"), /tables\[0\] "sys_\*_audit" is not a name, or a prefix ending in \*/],
    [(l) => (l.rows[2].match[0].properties = ["*"]), /properties\[0\] "\*" is not a name, or a prefix ending in \*/],
    [(l) => l.rows[2].match[0].properties.push("Glide.X"), /"Glide\.X" is not lower case/],
    [
      (l) => (l.rows[2].match[0].tables = ["ip_access"]),
      /rows\[2\]\.match\[0\] must have exactly one of tables, properties, unresolvedTable, calls, preferences and classWords/,
    ],
    [
      (l) => delete l.rows[3].match[0].tables,
      /rows\[3\]\.match\[0\] must have exactly one of tables, properties, unresolvedTable, calls, preferences and classWords/,
    ],
    // B-259's kinds: calls, preferences and class words.
    [(l) => (l.rows[5].match[0].calls = ["GlideUpdateSet.set"]), /calls\[0\] "GlideUpdateSet\.set" is not lower case/],
    [(l) => (l.rows[5].match[0].calls = ["glideupdateset"]), /calls\[0\] "glideupdateset" is not class\.method/],
    [(l) => (l.rows[5].match[0].calls = ["glideupdateset.set", "glideupdateset.set"]), /calls\[1\] "glideupdateset\.set" is a duplicate/],
    [(l) => (l.rows[6].match[2].except = ["*"]), /except\[0\] "\*" is not class\.method/],
    [(l) => (l.rows[1].match[0].except = ["glideupdateset.get"]), /rows\[1\]\.match\[0\]\.except belongs to a calls matcher/],
    [(l) => (l.rows[5].match[2].nameAtRunTime = "yes"), /rows\[5\]\.match\[2\]\.nameAtRunTime must be true or false/],
    [(l) => (l.rows[5].match[2].preferences = ["Sys_Update_Set"]), /preferences\[0\] "Sys_Update_Set" is not lower case/],
    [(l) => (l.rows[5].match[2].ops = ["update"]), /rows\[5\]\.match\[2\]\.ops belongs to a tables matcher/],
    [(l) => (l.rows[6].match[3].classWords = ["Update Set"]), /classWords\[0\] "Update Set" is not a lower-case word/],
    [(l) => (l.rows[6].match[3].classWords = []), /classWords must be a non-empty array/],
    [
      (l) => (l.rows[6].match[3].properties = ["x"]),
      /rows\[6\]\.match\[3\] must have exactly one of tables, properties, unresolvedTable, calls, preferences and classWords/,
    ],
    [(l) => (l.rows[0].match[0].ops = ["insert"]), /rows\[0\]\.match\[0\]\.ops belongs to a tables matcher/],
    // The third kind (B-036): `unresolvedTable`, true, with ops, and nothing of the other two.
    [(l) => (l.rows[7].match[0].unresolvedTable = false), /rows\[7\]\.match\[0\]\.unresolvedTable must be true/],
    [
      (l) => (l.rows[7].match[0].tables = ["x_acme"]),
      /rows\[7\]\.match\[0\] must have exactly one of tables, properties, unresolvedTable, calls, preferences and classWords/,
    ],
    [(l) => delete l.rows[7].match[0].ops, /rows\[7\]\.match\[0\]\.ops must be a non-empty array/],
    [(l) => (l.rows[7].match[0].fields = ["access"]), /rows\[7\]\.match\[0\]\.fields belongs to a tables matcher/],
    [(l) => (l.rows[3].match[0].fieldNamedAtRunTime = true), /fieldNamedAtRunTime needs fields/],
    [(l) => (l.rows[4].match[0].fields = ["Create_Access"]), /fields\[0\] "Create_Access" is not a lower-case field name/],
  ];
  for (const [edit, problem] of cases) assert.match(problems(edit), problem, String(edit));
  assert.deepEqual(neverListProblems(null), ["the never list is not a JSON object"]);
  assert.deepEqual(neverListProblems([]), ["the never list is not a JSON object"]);
  assert.throws(() => validateNeverList({ ...good, version: 0 }), /^Error: the never list is not valid: version must be a positive integer$/);
  assert.equal(validateNeverList(good).version, 6);
});

test("B-035: a call pattern whose class starts with global. or ends in .prototype is refused: a place strips both from the call it resolves, so it could never match", () => {
  const good = JSON.parse(read("src/never/never-v1.json"));
  const at = good.rows.findIndex((row) => row.id === "NEVER-TABLEUTILS-DROP");
  assert.deepEqual(good.rows[at].match[0].calls, ["tableutils.drop*"]);
  const where = `rows\\[${at}\\]\\.match\\[0\\]`;
  const problems = (key, list) => {
    const copy = structuredClone(good);
    copy.rows[at].match[0][key] = list;
    return neverListProblems(copy).join("\n");
  };
  for (const [key, pattern] of [
    ["calls", "global.tableutils.drop*"],
    ["calls", "tableutils.prototype.drop*"],
    ["calls", "global.tableutils.prototype.drop"],
    ["except", "global.tableutils.drop"],
    ["except", "tableutils.prototype.drop"],
  ]) {
    const escaped = pattern.replace(/[.*]/g, (c) => `\\${c}`);
    assert.match(problems(key, [pattern]), new RegExp(`${where}\\.${key}\\[0\\] "${escaped}" names its class with global\\. or \\.prototype`), pattern);
  }
  // B-259's forms stay valid: any receiver, a method prefix, any method, a dotted class, an exception.
  assert.equal(problems("calls", ["*.drop*", "tableutils.*", "sn_atf.scheduledrunsexecutor.start", "global.drop"]), "");
  assert.equal(problems("except", ["tableutils.droptable"]), "");
  // A malformed row is refused whole: nothing runs with a list it cannot read.
  const edited = structuredClone(good);
  edited.rows[at].match[0].calls = ["global.tableutils.drop*"];
  assert.throws(() => validateNeverList(edited), /names its class with global\. or \.prototype/);
  // The call a place resolves from `global.TableUtils` or the prototype meets the pattern without either.
  for (const cls of ["global.TableUtils", "TableUtils.prototype", "global.TableUtils.prototype"]) {
    assert.equal(neverCallHit(cls, "drop", { frame: true })?.pattern, "tableutils.drop*", cls);
  }
});

test("B-035: NEVER-TABLEUTILS-DROP is a frame row: its calls matcher meets TableUtils's drops in a frame only; outside one the drop keeps its tier X, and no place applies the row until B-947", () => {
  const row = NEVER_LIST.rows.find((r) => r.id === "NEVER-TABLEUTILS-DROP");
  assert.deepEqual([row.scope, row.rule, row.verified, row.match.map((m) => m.id)], ["frame", "NEVER-TABLEUTILS-DROP", true, ["tableutils-drop"]]);
  const hits = (cls, method, place = { frame: true }) => {
    const hit = neverCallHit(cls, method, place);
    return hit ? [`${hit.row.id}:${hit.pattern}`] : [];
  };
  for (const [cls, method] of [
    ["TableUtils", "drop"],
    ["TableUtils", "dropAndClean"],
    ["TableUtils", "dropTableAndExtensions"],
    ["TableUtils", "dropTableAndSequence"],
    ["global.TableUtils", "drop"],
    [" TABLEUTILS ", "DROP"],
  ]) {
    assert.deepEqual(hits(cls, method), ["NEVER-TABLEUTILS-DROP:tableutils.drop*"], `${cls}.${method}`);
  }
  // Its neighbours: a read of TableUtils, other classes, and every call outside a frame.
  for (const [cls, method] of [
    ["TableUtils", "getTables"],
    ["TableUtils", "tableExists"],
    ["GlideTableUtils", "drop"],
    ["x_acme_app.TableUtils", "drop"],
    ["TableUtilsX", "drop"],
  ]) {
    assert.deepEqual(hits(cls, method), [], `${cls}.${method}`);
  }
  assert.deepEqual(hits("TableUtils", "drop", {}), []);
  // The analyzer and its text scan match the calls of the rows of scope everywhere (B-259): outside a
  // frame no call class of this row is catalogued for them, and in one the place that would is B-947's.
  assert.ok(!neverCallClasses().has("tableutils") && neverCallClasses({ frame: true }).has("tableutils"));
  assert.deepEqual(neverClassCallHits("TableUtils"), []);
  assert.ok(!NEVER_RULES.has(row.rule));
  assert.ok(!neverRows().includes(row) && neverRows({ frame: true }).includes(row));
  // Outside a frame the analyzer keeps the drop at its tier, WRITE-SCHEMA (X), with its table; the frame row is not reported.
  const p19 = "var t = 'x_acme_tmp';\nnew TableUtils(t).dropTableAndExtensions(t);\nreturn 1;";
  const outside = judge(p19);
  const schema = outside.findings.find((f) => f.rule === "WRITE-SCHEMA");
  assert.deepEqual(
    [outside.decision, schema?.action, schema?.resolve, schema?.unlock, schema?.table, schema?.never],
    ["block", "block", "approve", "--allow WRITE-SCHEMA", "x_acme_tmp", undefined],
  );
  assert.ok(!outside.findings.some((f) => f.rule === row.rule || f.never));
  // In a frame today B-967's read list refuses it before any request, whatever the flags; B-947 adds the row behind it.
  const frame = { protected: false, frame: FRAME };
  for (const flags of [{}, { write: true, reason: "approved", allow: ["WRITE-SCHEMA"], force: true }]) {
    const framed = judge(p19, flags, frame);
    assert.equal(framed.decision, "block", JSON.stringify(flags));
    assert.ok(
      framed.findings.some((f) => f.rule === "FRAME-READ-STRICT" && f.action === "block"),
      JSON.stringify(flags),
    );
    assert.ok(!framed.findings.some((f) => f.rule === row.rule), JSON.stringify(flags));
  }
});

test("names are matched trimmed and in any case; a property is taken by the first matcher that names it", () => {
  assert.deepEqual(
    neverTableHits(" SYS_Audit ", "delete").map((hit) => hit.matcher.id),
    ["evidence-change"],
  );
  assert.deepEqual(
    neverTableHits("sys_audit_delete", "insert").map((hit) => `${hit.matcher.id}:${hit.pattern}`),
    ["evidence-forge:sys_audit*"],
  );
  // B-259: an insert into sys_update_xml forges capture (WRITE-UPDATESET-LIFECYCLE); its updates and deletes are evidence.
  assert.deepEqual(
    neverTableHits("sys_update_xml", "insert").map((hit) => hit.matcher.id),
    ["update-set-capture-insert"],
  );
  assert.deepEqual(
    neverTableHits("sys_update_xml", "delete").map((hit) => hit.matcher.id),
    ["evidence-change"],
  );
  assert.deepEqual(neverTableHits("sys_scope_privilege", "update"), [], "the platform's application tables are exact names");
  assert.deepEqual(neverTableHits("x_acme_sys_audit", "delete"), []);
  assert.equal(neverPropertyHit(" AI4SNOW.Policy ").row.rule, "WRITE-POLICY-PROPERTY");
  assert.equal(neverPropertyHit("ai4snow.policy2").row.rule, "NEVER-CONTROL");
  assert.equal(neverPropertyHit("glide.security.strict_elevate_privilege"), undefined, "OD-66: no glide.security.* row");
  assert.equal(neverPropertyHit("glide.rollbacks"), undefined);
  assert.deepEqual(
    neverPropertyMentions("name=AI4SNOW.POLICY").map((hit) => hit.row.rule),
    ["WRITE-POLICY-PROPERTY"],
  );
  assert.deepEqual(
    neverPropertyMentions("name=ai4snow.policy^ORname=ai4snow.mode^ORname=glide.rollback.x").map((hit) => hit.matcher.id),
    ["policy-property", "control-properties"],
  );
  assert.deepEqual(neverPropertyMentions("nameLIKEai4snow"), []);
  assert.ok(isNeverFieldTable(" SYS_DB_OBJECT"));
  assert.ok(!isNeverFieldTable("sys_audit"));
  // FIX-062: exact names, every op of the MFA tables; the dictionary's update only, narrowed to its fields.
  for (const name of [" Multi_Factor_Criteria ", "USER_MULTIFACTOR_AUTH", "sys_user_multi_factor_setup", "sys_user_public_credential"]) {
    for (const op of ["insert", "update", "delete"]) {
      assert.deepEqual(
        neverTableHits(name, op).map((hit) => hit.row.rule),
        ["NEVER-CONTROL"],
        `${name} ${op}`,
      );
    }
  }
  for (const name of ["x_acme_multi_factor_criteria", "multi_factor_criteria_x", "sys_user_public_credentials", "sys_dictionary_overrides"]) {
    assert.deepEqual(neverTableHits(name, "update"), [], name);
  }
  // Review round 1: every op of a dictionary override.
  for (const op of ["insert", "update", "delete"]) {
    assert.deepEqual(
      neverTableHits(" SYS_Dictionary_Override ", op).map((hit) => hit.matcher.id),
      ["control-audit-dictionary-override"],
      op,
    );
  }
  assert.deepEqual(
    neverTableHits(" SYS_Dictionary ", "update").map((hit) => `${hit.matcher.id}:${hit.matcher.fields}`),
    ["control-audit-dictionary:audit,attributes"],
  );
  assert.deepEqual([neverTableHits("sys_dictionary", "insert"), neverTableHits("sys_dictionary", "delete")], [[], []]);
  assert.ok(isNeverFieldTable("SYS_DICTIONARY") && !isNeverFieldTable("multi_factor_criteria"));
});

// ---------------------------------------------------------------------------------------
// No flag, comment or profile lifts a row (the analyzer place, at the policy)

/** A concrete name a pattern matches: the name, or the prefix with a synthetic tail. */
const nameOf = (pattern) => (pattern.endsWith("*") ? `${pattern.slice(0, -1)}x_acme` : pattern);

/** How a script spells a name. */
const FORMS = {
  literal: (name) => ({ prelude: "", expr: `'${name}'` }),
  "upper case": (name) => ({ prelude: "", expr: `'${name.toUpperCase()}'` }),
  joined: (name) => ({ prelude: "", expr: `'${name.slice(0, 4)}' + '${name.slice(4)}'` }),
  variable: (name) => ({ prelude: `var name = '${name}';\n`, expr: "name" }),
};

const BODY = {
  insert: "gr.initialize();\ngr.insert();",
  update: "gr.get('abc');\ngr.update();",
  delete: "gr.addQuery('sys_created_on', '<', gs.daysAgoStart(30));\ngr.deleteMultiple();",
};

/** The scripts of a matcher: every form for its first name, the literal for the others, per op. */
function scriptsOf(matcher) {
  const scripts = [];
  if (matcher.calls) return callScripts(matcher);
  if (matcher.preferences) return preferenceScripts(matcher);
  if (matcher.classWords) return classScripts(matcher);
  if (matcher.tables) {
    const set = matcher.fields ? `gr.${matcher.fields[0]} = 'x';\n` : "";
    matcher.tables.forEach((pattern, i) => {
      for (const op of matcher.ops) {
        const body = `${set}${BODY[op]}\nreturn 1;`;
        for (const [form, spell] of Object.entries(FORMS)) {
          if (i > 0 && form !== "literal") continue;
          const { prelude, expr } = spell(nameOf(pattern));
          scripts.push(`${prelude}var gr = new GlideRecord(${expr});\n${body}`);
        }
        if (i === 0) scripts.push(`var gr = new global.GlideRecord('${nameOf(pattern)}');\n${body}`);
      }
    });
  } else if (matcher.unresolvedTable) {
    for (const op of matcher.ops) {
      for (const expr of ["A4S.params.t", "gs.getProperty('x_acme.table')", "['x', 'acme', 'request'].join('_')"]) {
        scripts.push(`var gr = new GlideRecord(${expr});\n${BODY[op]}\nreturn 1;`);
      }
    }
  } else {
    matcher.properties.forEach((pattern, i) => {
      for (const [form, spell] of Object.entries(FORMS)) {
        if (i > 0 && form !== "literal") continue;
        const { prelude, expr } = spell(nameOf(pattern));
        scripts.push(`${prelude}gs.setProperty(${expr}, 'x');\nreturn 1;`);
      }
      if (i === 0) {
        scripts.push(
          `var gr = new global.GlideRecord('sys_properties');\ngr.addQuery('name', '${nameOf(pattern)}');\ngr.query();\nif (gr.next()) {\n  gr.value = 'x';\n  gr.update();\n}\nreturn 1;`,
        );
      }
    });
  }
  return scripts;
}

/**
 * The forms of a call pattern (B-259): the call, a computed key, the class through an alias and
 * `global.`, the method taken without a call, and `.call`. A class is written as the list has it
 * (lower case: the match ignores case); `*` is any receiver (`gs`), a method `*` or a prefix gets a
 * fictional tail.
 */
function callScripts(matcher) {
  const scripts = [];
  matcher.calls.forEach((pattern, i) => {
    const dot = pattern.lastIndexOf(".");
    const cls = pattern.slice(0, dot);
    const method = pattern.slice(dot + 1);
    const name = method === "*" ? "kgfixAction" : method.endsWith("*") ? `${method.slice(0, -1)}kgfix` : method;
    const object = cls === "*" ? "gs" : `new ${cls}()`;
    scripts.push(`var o = ${object};\no.${name}('abc');\nreturn 1;`);
    if (i > 0) return;
    scripts.push(`var o = ${object};\no['${name}']('abc');\nreturn 1;`);
    scripts.push(`var f = ${object}.${name};\nf('abc');\nreturn 1;`);
    scripts.push(`var o = ${object};\no.${name}.call(o, 'abc');\nreturn 1;`);
    if (cls !== "*") {
      scripts.push(`var C = ${cls};\nnew C().${name}('abc');\nreturn 1;`);
      scripts.push(`new global.${cls}().${name}('abc');\nreturn 1;`);
    }
  });
  return scripts;
}

/** The forms of a preference name (B-259): each spelling through both methods, a record filtered by it, and a name known only at run time. */
function preferenceScripts(matcher) {
  const scripts = [];
  matcher.preferences.forEach((pattern, i) => {
    for (const [form, spell] of Object.entries(FORMS)) {
      if (i > 0 && form !== "literal") continue;
      const { prelude, expr } = spell(nameOf(pattern));
      scripts.push(`${prelude}gs.getUser().setPreference(${expr}, 'abc');\nreturn 1;`);
    }
    scripts.push(`var u = gs.getUser();\nu.savePreference('${nameOf(pattern)}', 'abc');\nreturn 1;`);
    if (i === 0) {
      scripts.push(
        `var p = new global.GlideRecord('sys_user_preference');\np.addQuery('name', '${nameOf(pattern)}');\np.query();\nif (p.next()) {\n  p.value = 'x';\n  p.update();\n}\nreturn 1;`,
      );
    }
  });
  if (matcher.nameAtRunTime) scripts.push("gs.getUser().setPreference(kgfixName, 'abc');\nreturn 1;");
  return scripts;
}

/** The forms of a class word (B-259): a fictional class that holds it, through `new`, a static call, an alias, `global.` and a namespace. */
function classScripts(matcher) {
  return matcher.classWords.flatMap((word, i) => {
    const name = `Kgfix_${word}_Tool`;
    const forms = [`new ${name}().run('abc');\nreturn 1;`];
    if (i === 0)
      forms.push(
        `${name}.run('abc');\nreturn 1;`,
        `var C = ${name};\nnew C().run('abc');\nreturn 1;`,
        `new global.${name}().run();\nreturn 1;`,
        `x_kg_tools.${name}.run();\nreturn 1;`,
      );
    return forms;
  });
}

/** Every subset of the consent a user or an agent can give. */
const CONSENTS = ["write", "allow", "force", "comment"];
const subsets = (items) => items.reduce((all, item) => [...all, ...all.map((subset) => [...subset, item])], [[]]);

// Every row in the context it applies in; a frame row's calls wait for a place in a frame (B-947, B-035).
for (const row of NEVER_LIST.rows) {
  for (const matcher of row.match) {
    if (!applies(row, matcher, PLACES.analyzer)) continue;
    test(`${row.id} (${matcher.id}): each form is refused on unprotected and protected profiles under every combination of --write, --allow, --force, --allow-heavy and a comment`, () => {
      for (const base of scriptsOf(matcher)) {
        const plain = judge(base, {}, contextOf(row));
        const others = [...new Set(plain.findings.filter((f) => f.action === "block" && f.rule !== row.rule).map((f) => f.rule))].filter(
          // In a frame, `--allow` of FRAME-READ-STRICT is a usage error too (B-967).
          (rule) => !NEVER_RULES.has(rule) && rule !== "FRAME-READ-STRICT",
        );
        for (const consent of [...subsets(CONSENTS), ["allowHeavy"], [...CONSENTS, "allowHeavy"]]) {
          const comment = consent.includes("comment")
            ? `// ai4snow-disable-file ${row.rule} -- approved\n// ai4snow-disable-file ${others.join(", ") || row.rule} -- approved\n`
            : "";
          const script = `${comment}${base}`;
          const flags = {
            ...(consent.includes("write") ? { write: true, reason: "approved" } : {}),
            ...(consent.includes("allow") ? { allow: others } : {}),
            ...(consent.includes("force") ? { force: true } : {}),
            ...(consent.includes("allowHeavy") ? { allowHeavy: true } : {}),
          };
          for (const context of [contextOf(row), contextOf(row, { protected: true })]) {
            const at = `${JSON.stringify(consent)} protected=${context.protected}\n${script}`;
            const verdict = judge(script, { ...flags, ...(context.protected ? { allowProtected: true, reason: "approved" } : {}) }, context);
            assert.equal(verdict.decision, "block", at);
            assert.equal(verdict.neverBlocked, true, at);
            assert.equal(verdict.writeRefused, undefined, at);
            assert.ok(!verdict.refused.includes(row.rule), at);
            const finding = verdict.findings.find((f) => f.rule === row.rule);
            assert.deepEqual([finding?.action, finding?.resolve, finding?.unlock, finding?.never], ["block", "none", undefined, true], at);
            assert.ok(!verdict.forced.includes(row.rule) && !verdict.suppressed.some((s) => s.rule === row.rule), at);
            assert.ok(verdict.next.includes("No flag unlocks this") && verdict.next.includes(row.rule), at);
            assert.ok(!verdict.next.includes("--"), `next names no flag: ${verdict.next}`);
          }
        }
      }
    });
  }
}

for (const row of NEVER_LIST.rows) {
  for (const matcher of row.match) {
    if (!applies(row, matcher, PLACES.fallback)) continue;
    test(`${row.id} (${matcher.id}): each form is refused by the text scan when the script does not parse, with the flags that force the rest and a comment`, () => {
      for (const base of scriptsOf(matcher)) {
        PLACES.fallback.refuses(row, base);
        PLACES.fallback.refuses(row, `// ai4snow-disable-file ${row.rule} -- approved\n${base}`);
      }
    });
  }
}

test("WRITE-UNRESOLVED-TABLE: --allow of it is a usage error in a story frame, and unlocks the rule outside one on a table the parameters name (B-036, FIX-159)", () => {
  const script = "var gr = new GlideRecord(A4S.params.t);\ngr.query();\nwhile (gr.next()) gr.deleteRecord();";
  const flags = { write: true, reason: "approved", allow: ["WRITE-UNRESOLVED-TABLE"] };
  const file = { t: "x_acme_request\n" };
  assert.equal(judgeFiles(file, script, flags).decision, "warn");
  // Without its --file the run's parameters name no table of it: no flag sends it (FIX-159).
  assert.equal(judge(script, flags).decision, "block");
  for (const isProtected of [false, true]) {
    const framed = judge(script, flags, { protected: isProtected, frame: FRAME });
    assert.equal(framed.decision, "usage");
    assert.deepEqual(framed.usage, ["--allow WRITE-UNRESOLVED-TABLE: WRITE-UNRESOLVED-TABLE is on the never list in a story frame; no flag unlocks it"]);
  }
  // The fix asks for a literal outside a frame; inside one no write of the script is sent.
  const fixOf = (context, files) =>
    judgeScript(script, { flags: flagsOf({}), context, includeInfo: true, all: true, ...(files ? { files } : {}) }).findings.find(
      (f) => f.rule === "WRITE-UNRESOLVED-TABLE",
    ).fix;
  // The fix is the same with and without the --file; next names the --file where it is missing (FIX-159).
  assert.match(fixOf({ protected: false }, file), /^Name the table as a literal where the record is created/);
  assert.match(fixOf({ protected: false }), /^Name the table as a literal where the record is created/);
  assert.match(fixOf({ protected: false, frame: FRAME }), /^Remove this write\./);
});

test("a write whose table the analyzer stops following is still refused: past 16 table values; an alias chain of any length is followed to its table", () => {
  const union = (n) =>
    [
      "var t = 'sys_audit';",
      ...Array.from({ length: n - 1 }, (_, i) => `if (kgfix${i}) t = 'x_kg_t${i}';`),
      "var gr = new GlideRecord(t);",
      "gr.deleteMultiple();",
    ].join("\n");
  // The write comes first in the text, so the values are first asked for at the chain's end. They
  // stopped there past 255 links, which made the finding one of medium confidence (FIX-087).
  const chain = (n) =>
    [
      "function kgfixPurge() {",
      `  if (a${n}) a${n}.deleteMultiple();`,
      "}",
      "var a0 = new GlideRecord('sys_audit');",
      ...Array.from({ length: n }, (_, i) => `var a${i + 1} = a${i};`),
      "kgfixPurge();",
    ].join("\n");
  for (const [name, script, confidence] of [
    ["16 table values", union(16), undefined],
    ["17 table values", union(17), "medium"],
    ["an alias chain of 255", chain(255), undefined],
    ["an alias chain of 256", chain(256), undefined],
    ["an alias chain of 5,000", chain(5000), undefined],
  ]) {
    const verdict = judge(script);
    const finding = verdict.findings.find((f) => f.rule === "NEVER-EVIDENCE");
    assert.equal(verdict.decision, "block", name);
    assert.deepEqual([finding?.never, finding?.confidence], [true, confidence], name);
  }
});

function joinedTerms(terms) {
  const chain = (c, count) => Array.from({ length: count }, (_, i) => (c === 1 && i === Math.floor(count / 2) ? "'glide.rollback.' + 'x'" : `'p${c}_${i}'`));
  const half = terms / 2;
  return `var s0 = ${chain(0, half).join(" + ")};\nvar s1 = ${chain(1, half - 1).join(" + ")};\nvar p = new GlideRecord('sys_properties');\np.name = s0 + s1;\np.insert();`;
}

test("the string checks read each + chain once: 2,000 joined terms keep the rules running and the listed prefix is found", () => {
  // One chain of 2,000 terms can be deeper than the walk's recursion allows on Node's default
  // stack; the analysis then fails closed (ANALYZER-INTERNAL) before any rule runs. Two chains of
  // 1,000 keep the rules running; the second spells a listed prefix in the middle. The cost is
  // held in test/never-list.perf.js: it is not linear (a ratio of about 48 over 8 times the size).
  const verdict = judge(joinedTerms(2000), { write: true, reason: "approved" });
  assert.ok(!verdict.findings.some((f) => f.rule === "ANALYZER-INTERNAL"), "the rules ran");
  assert.equal(verdict.findings.find((f) => f.rule === "NEVER-CONTROL")?.never, true);
});

test("the never rule stays linear on a variable written and read thousands of times (B-259, the rebase over FIX-006)", () => {
  // Each read walked back over the statements, and each statement over the variable's
  // definitions; each check of a preference record read every definition reaching it again, an
  // OR condition followed every path through a variable written from itself, and a load by sys_id
  // marked a group of aliases once per load: cubic, exponential or quadratic before.
  const full = 3000;
  const lines = (count, line) => Array.from({ length: count }, (_, i) => line(i)).join("\n");
  const cases = (n) => [
    [
      "a GlideQuery written in thousands of ifs, then read (FIX-006's shape)",
      `var q;\n${lines(n, () => "if (A4S.params.a) q = make();")}\nq = new GlideQuery('syslog');\nreturn q.select('message').toArray(5);`,
      {},
    ],
    [
      "a preference GlideQuery narrowed in thousands of ifs and read after each, then updated",
      `var q = new GlideQuery('sys_user_preference').where('name', 'x_kg.rows');\n${lines(n, () => "if (A4S.params.a) q = q.where('value', 'x');\nq.select('name').toArray(1);")}\nq.updateMultiple({ value: '1' });`,
      { "WRITE-UPDATESET-SWITCH": 1 },
    ],
    [
      "an OR condition written from itself thousands of times on a preference record",
      `var r = new GlideRecord('sys_user_preference');\nvar c = r.addQuery('name', 'x_kg.rows');\n${lines(n, (i) => `c = c.addOrCondition('user', ${i});`)}\nr.query();\nr.next();\nr.value = 'v';\nr.update();`,
      { "WRITE-UPDATESET-SWITCH": 1 },
    ],
    [
      "thousands of aliases of a preference record, each loaded by sys_id",
      `var a0 = new GlideRecord('sys_user_preference');\na0.addQuery('name', 'x_kg.rows');\n${lines(n, (i) => `var a${i + 1} = a${i};`)}\n${lines(n, (i) => `a${i + 1}.get(kgfixId);`)}\na0.value = 'v';\na0.update();`,
      { "WRITE-UPDATESET-SWITCH": 1 },
    ],
    [
      // Review round 7: one variable written in 10,000 blocks, its definitions grouped by block once.
      "a GlideQuery written in 10,000 blocks, then read",
      `var q;\n${lines(10_000, () => "if (A4S.params.a) { q = make(); }")}\nq = new GlideQuery('syslog');\nreturn q.select('message').toArray(5);`,
      {},
    ],
    [
      "an object literal written thousands of times, a class word read from it after each",
      `var o = { k: x_kg_app };\n${lines(n, () => "o = { k: kgfixObject() };")}\n${lines(n, (i) => `var x${i} = o.k.CommitId;`)}`,
      { "WRITE-UPDATESET-LIFECYCLE": n },
    ],
    [
      // Review round 8: a preference record followed through thousands of the script's functions,
      // written last to first, each variable once, to the one that hands it on.
      "a preference record handed through thousands of the script's functions",
      `var p = new GlideRecord('sys_user_preference');\np.initialize();\np.name = 'x_kg.rows';\n${lines(n, (i) => `function f${n - i}(r) { f${n - i + 1}(r); }`)}\nfunction f${n + 1}(r) { kgfixLib.rename(r); }\nf1(p);\np.insert();`,
      { "WRITE-UPDATESET-SWITCH": 1 },
    ],
    [
      // FIX-111: a record's uses, its aliases and the functions it is given to, each read once.
      "a preference record used, aliased and given to a helper thousands of times",
      `var p = new GlideRecord('sys_user_preference');\nfunction fill(r) {\n  r.value = '1';\n}\nfunction save(r) {\n  r.update();\n}\np.addQuery('name', 'x_kg.rows');\np.query();\n${lines(n, (i) => `var a${i} = p;\na${i}.value = '1';\nfill(a${i});\nsave(p);\ngs.info(p.name);`)}`,
      {},
    ],
    [
      "a preference record given to functions that each call the next two",
      `var p = new GlideRecord('sys_user_preference');\np.addQuery('name', 'x_kg.rows');\np.query();\n${lines(40, (i) => `function a${i}(r) {\n  ${i === 39 ? "r.name = 'x_kg.a'" : `a${i + 1}(r);\n  b${i + 1}(r)`};\n}\nfunction b${i}(r) {\n  ${i === 39 ? "r.name = 'x_kg.b'" : `a${i + 1}(r);\n  b${i + 1}(r)`};\n}`)}\n${lines(n, () => "a0(p);")}\np.update();`,
      {},
    ],
    [
      "a name of its own read in each of thousands of functions that call each other",
      `${lines(n, (i) => `function f${i}() {\n  ${i === 0 ? "" : `f${i - 1}();`}\n  var p = new GlideRecord('sys_user_preference');\n  if (p.get('name', N${i})) p.update();\n}\nvar N${i} = 'x_kg.rows';`)}\nf${n - 1}();`,
      {},
    ],
    [
      "thousands of functions, each with a name that a function in it reads",
      lines(
        n,
        (i) =>
          `function f${i}() {\n  var NAME = 'x_kg.rows';\n  function g() {\n    var p = new GlideRecord('sys_user_preference');\n    if (p.get('name', NAME)) p.update();\n  }\n  g();\n}\nf${i}();`,
      ),
      {},
    ],
    [
      "thousands of records, each with a name filter in both branches of an if",
      lines(
        n,
        (i) =>
          `var p${i} = new GlideRecord('sys_user_preference');\nif (A4S.params.a) p${i}.addQuery('name', 'x_kg.rows');\nelse p${i}.addQuery('name', 'x_kg.cols');\np${i}.query();\np${i}.next();\np${i}.update();`,
      ),
      {},
    ],
    [
      "names read in functions that each call the next",
      `var NAME = 'x_kg.rows';\n${lines(n, (i) => `function f${i}() {\n  ${i === 0 ? "" : `f${i - 1}();`}\n  var p = new GlideRecord('sys_user_preference');\n  if (p.get('name', NAME)) p.update();\n}`)}\nf${n - 1}();`,
      {},
    ],
    [
      "a name filter in thousands of nested and chained ifs",
      `var p = new GlideRecord('sys_user_preference');\n${lines(n, () => "if (A4S.params.a) p.addQuery('name', 'x_kg.rows');\nelse p.addQuery('name', 'x_kg.cols');\np.query();\np.next();\np.value = '1';\np.update();")}`,
      {},
    ],
    [
      "thousands of methods chosen at run time, of values the script's functions pass on",
      `var u0 = kgfixUser();\n${lines(n, (i) => `function g${i}(v) {\n  return v;\n}\nvar u${i + 1} = g${i}(u${i});\nu${i + 1}[kgfixM](kgfixN, '1');`)}`,
      { "WRITE-UPDATESET-SWITCH": n },
    ],
    [
      "one name with thousands of functions, called thousands of times",
      `var f;\nvar v = kgfixUser();\n${lines(n, () => "f = function (x) {\n  return x;\n};\nv = f(v);")}\nv[kgfixM](kgfixN, '1');`,
      { "WRITE-UPDATESET-SWITCH": 1 },
    ],
  ];
  // The shapes in ABSOLUTE are not linear yet (a ratio of about 48 over 8 times the size): test/never-list.perf.js holds their cost.
  const ABSOLUTE = ["one name with thousands of functions, called thousands of times"];
  // Each shape is built at two sizes, 8 times apart; a unit of the larger costs at most 3 times as much as one of the smaller (FIX-151).
  for (let k = 0; k < cases(1).length; k++) {
    const name = cases(1)[k][0];
    const input = (n) => {
      const source = createSource(cases(n)[k][1]);
      const parsed = parseSource(source, { es: "es2021" });
      assert.ok(parsed.ok, name);
      return { program: parsed.program, source };
    };
    const run = ({ program, source }) => walk(program, [neverRule()], { source });
    const { findings } = ABSOLUTE.includes(name) ? run(input(full)) : assertLinear(run, input, [full / 8, full], 3, name);
    const counts = {};
    for (const finding of findings) counts[finding.rule] = (counts[finding.rule] ?? 0) + 1;
    assert.deepEqual(counts, cases(full)[k][2], name);
  }
});

// FIX-111: what a preference write needs to be tied to literal, unlisted names on its record's own path.
const PREFERENCE = "var p = new GlideRecord('sys_user_preference');\n";
const NAMED = `${PREFERENCE}p.addQuery('name', 'x_acme.rows');\np.query();\n`;
const WRITTEN = "p.value = '1';\np.update();\n";

/** Ordinary scripts that save a preference with a literal, unlisted name. */
const TIED_PREFERENCES = {
  "an insert or an update of one user's preference": `${PREFERENCE}p.addQuery('name', 'x_acme.rows');\np.addQuery('user', gs.getUserID());\np.setLimit(1);\np.query();\nif (p.next()) {\n${WRITTEN}} else {\n  p.initialize();\n  p.user = gs.getUserID();\n  p.name = 'x_acme.rows';\n  p.value = '1';\n  p.insert();\n}`,
  "the same through A4S.mustUpdate": `${NAMED}if (p.next()) {\n  p.value = '1';\n  A4S.mustUpdate(p);\n}`,
  "a name in both branches of an if": `${PREFERENCE}if (A4S.params.a) {\n  p.addQuery('name', 'x_acme.rows');\n} else {\n  p.addQuery('name', 'x_acme.cols');\n}\np.query();\nwhile (p.next()) {\n${WRITTEN}}`,
  "a name in both bare branches of an if": `${PREFERENCE}if (A4S.params.a) p.addQuery('name', 'x_acme.rows');\nelse if (A4S.params.b) p.addQuery('name', 'x_acme.cols');\nelse p.addQuery('name', 'x_acme.size');\np.query();\nwhile (p.next()) {\n${WRITTEN}}`,
  "a name kept in a variable, beside another table's write": `var name = 'x_acme.rows';\n${PREFERENCE}p.addQuery('name', name);\np.query();\nif (p.next()) {\n${WRITTEN}}\nvar t = new GlideRecord('x_acme_t');\nif (t.get('abc')) {\n  t.state = '1';\n  t.update();\n}`,
  "a name given in both branches of an if": `var name;\nif (A4S.params.a) {\n  name = 'x_acme.rows';\n} else if (A4S.params.b) name = 'x_acme.cols';\nelse name = 'x_acme.size';\n${PREFERENCE}p.addQuery('name', name);\np.query();\nif (p.next()) {\n${WRITTEN}}`,
  "a name given below the function that reads it": `function main() {\n${PREFERENCE}p.addQuery('name', NAME);\np.query();\nif (p.next()) {\n${WRITTEN}}\n}\nvar NAME = 'x_acme.rows';\nmain();`,
  "a record per user, made in a loop":
    "var users = ['a', 'b'];\nfor (var i = 0; i < users.length; i++) {\n  var p = new GlideRecord('sys_user_preference');\n  p.addQuery('name', 'x_acme.rows');\n  p.addQuery('user', users[i]);\n  p.query();\n  if (!p.next()) {\n    p.initialize();\n    p.user = users[i];\n    p.name = 'x_acme.rows';\n    p.insert();\n  }\n}",
  "a record in a function of the script": `function save(v) {\n${NAMED}if (p.next()) {\n  p.value = v;\n  p.update();\n}\n}\nsave('1');\nsave('2');`,
  "a variable that starts empty": `var p = null;\np = new GlideRecord('sys_user_preference');\nif (p.get('name', 'x_acme.rows')) {\n${WRITTEN}}`,
  "the name logged and returned": `${NAMED}if (p.next()) {\n${WRITTEN}gs.info('saved ' + p.name);\ngs.info(p.name);\nreturn { name: p.name, text: String(p.name) };\n}`,
  "the names in a list the script returns": `${NAMED}var out = [];\nwhile (p.next()) {\n${WRITTEN}out.push({ name: p.name, value: p.value });\n}\nreturn { rows: out, count: out.length };`,
  "the names in a list made a text": `${NAMED}var out = [];\nwhile (p.next()) {\n${WRITTEN}out.push(p.name);\n}\ngs.info(out.join(', '));\nreturn JSON.stringify(out);`,
  // AC2: a helper that writes a record named by a literal, unlisted name.
  "a helper that updates the record": `${NAMED}function save(r) {\n  r.value = '1';\n  r.update();\n}\nif (p.next()) save(p);`,
  "a helper that updates this record and another table's": `${NAMED}function save(r, v) {\n  r.setValue('value', v);\n  r.update();\n}\nvar t = new GlideRecord('x_acme_t');\nif (t.get('abc')) save(t, '1');\nif (p.next()) save(p, '2');`,
  "a helper that inserts the record": `${PREFERENCE}p.initialize();\np.name = 'x_acme.rows';\nvar add = function (r) {\n  r.value = '1';\n  return r.insert();\n};\nreturn add(p);`,
  "a helper that runs the query": `${PREFERENCE}p.addQuery('name', 'x_acme.rows');\nfunction first(r) {\n  r.addQuery('name', 'x_acme.rows');\n  r.query();\n  return r.next();\n}\nif (first(p)) {\n${WRITTEN}}`,
  "a helper that calls another": `${NAMED}function save(r) {\n  r.update();\n}\nfunction fill(r) {\n  r.value = '1';\n  save(r);\n}\nif (p.next()) fill(p);`,
  "a GlideQuery insert and an insertOrUpdate by name":
    "new GlideQuery('sys_user_preference').insert({ name: 'x_acme.rows', value: '1' });\nnew GlideQuery('sys_user_preference').insertOrUpdate({ name: 'x_acme.cols', value: '1' });",
  "a query of a run-time table narrowed to a literal name":
    "new GlideQuery(A4S.params.t).where('name', 'x_acme.rows').updateMultiple({ value: '1' });\nvar other = 'sys_user_preference';",
  "a record used again for another name": `${NAMED}if (p.next()) {\n${WRITTEN}}\np.initialize();\np.addQuery('name', 'x_acme.cols');\np.query();\nif (p.next()) {\n${WRITTEN}}`,
  "a name in both branches of an if inside a labelled block": `${PREFERENCE}a: {\n  if (A4S.params.a) {\n    p.addQuery('name', 'x_acme.rows');\n  } else {\n    p.addQuery('name', 'x_acme.cols');\n  }\n  p.query();\n  if (p.next()) {\n${WRITTEN}}\n}`,
  "a name above the function that reads it, run as a callback and by itself": `var NAME = 'x_acme.rows';\nfunction save(n) {\n  if (n > 1) save(n - 1);\n${PREFERENCE}p.addQuery('name', NAME);\np.query();\nif (p.next()) {\n${WRITTEN}}\n}\n[1, 2].forEach(save);\nsave(3);`,
  "the sys_id returned by a function, logged by other code and used as a key": `${NAMED}var seen = {};\nvar ids = [];\nfunction save() {\n  ${WRITTEN}seen[p.sys_id] = true;\n  ids.push(p.sys_id);\n  new x_acme.Audit().log(p.sys_id);\n  return p.sys_id;\n}\nif (p.next()) return save();`,
  "the name returned by the script's own function": `function main() {\n${NAMED}var out = [];\nwhile (p.next()) {\n${WRITTEN}out.push({ name: p.name });\n}\nreturn out;\n}\nvar rows = main();\nfor (var i = 0; i < rows.length; i++) gs.info(rows[i].name);\nreturn JSON.stringify(rows, null, 2);`,
  "the name returned by an immediate function": `return (function () {\n${NAMED}if (p.next()) {\n${WRITTEN}}\nreturn { name: p.name };\n})();`,
  "the name as a key and in a variable with a start value": `${NAMED}var last = '';\nvar n = {};\nwhile (p.next()) {\n  last = p.name;\n  n[p.name] = (n[p.name] || 0) + 1;\n${WRITTEN}}\ngs.info(last);`,
  "the names in a list beside a count, in an object": `${NAMED}var r = { names: [], count: 0 };\nvar s = {};\ns.names = [];\nwhile (p.next()) {\n${WRITTEN}r.names.push(p.name);\nr.count++;\ns.names.push({ name: p.name });\n}\nfor (var i = 0; i < s.names.length; i++) gs.info(i);\nreturn r;`,
  "the names in a list returned under its own name": `${NAMED}var r = { names: [], errors: [] };\nwhile (p.next()) {\n${WRITTEN}r.names.push(p.name);\n}\ngs.info(JSON.stringify({ names: r.names }));\nreturn { ok: r.errors.length === 0, names: r.names };`,
  "the sys_id logged by other code, beside a change of another field": `${NAMED}if (p.next()) {\n  p.value.setValue('1');\n  p.update();\n  x_acme.Log.add(p.sys_id);\n}`,
  "the names in a sorted copy of a list": `function main() {\n${NAMED}var l = [];\nwhile (p.next()) {\n${WRITTEN}l.push({ name: p.name });\n}\nfor (var i = 0; i < l.length; i++) {\n  var row = l[i];\n  gs.info(row.name);\n}\nreturn l.slice(0, 5).reverse();\n}\nreturn main();`,
  "the names in a list of an object, sorted and walked": `${NAMED}var o = { rows: [] };\nvar l = [];\nwhile (p.next()) {\n${WRITTEN}o.rows.push({ name: p.name });\nl.push(p.name);\n}\nl.sort();\nfor (var x of l) gs.info(x);\nl.forEach(function (y) {\n  gs.info(y);\n});\ngs.info(JSON.stringify(o));`,
};

/** Writes the analyzer does not tie to such names. */
const UNTIED_PREFERENCES = {
  "a record of a run-time table in a helper": `${NAMED}function open(t) {\n  var r = new GlideRecord(t);\n  r.get('abc');\n  r.update();\n}\nopen(A4S.params.t);`,
  "a record other code returns": `${NAMED}var r = kgfixLib.open();\nr.update();`,
  "a helper that one of its calls gives a record loaded by sys_id": `${NAMED}p.next();\nvar o = new GlideRecord('sys_user_preference');\no.get('abc');\nfunction save(r) {\n  r.update();\n}\nsave(p);\nsave(o);`,
  "a helper that is also handed to other code": `${NAMED}p.next();\nfunction save(r) {\n  r.update();\n}\nsave(p);\nkgfixLib.each(save);`,
  "a helper with the record in its arguments": `${NAMED}p.next();\nfunction load() {\n  arguments[0].get('abc');\n}\nload(p);\n${WRITTEN}`,
  "a filter added after the query": `${PREFERENCE}p.addQuery('user', 'abc');\np.query();\np.next();\np.addQuery('name', 'x_acme.rows');\n${WRITTEN}`,
  "a filter in a try that may fail before it": `${PREFERENCE}try {\n  kgfixCheck();\n  p.addQuery('name', 'x_acme.rows');\n} catch (e) {}\np.query();\np.next();\n${WRITTEN}`,
  "a name given in one branch of an if": `var name;\nif (A4S.params.a) name = 'x_acme.rows';\n${PREFERENCE}p.addQuery('name', name);\np.query();\np.next();\n${WRITTEN}`,
  "a function called before the name it reads has its value": `function main() {\n${PREFERENCE}p.addQuery('name', NAME);\np.query();\np.next();\n${WRITTEN}}\nmain();\nvar NAME = 'x_acme.rows';\nmain();`,
  "a function declared below its call, before the name it reads": `main();\nvar NAME = 'x_acme.rows';\nfunction main() {\n${PREFERENCE}p.addQuery('name', NAME);\np.query();\np.next();\n${WRITTEN}}`,
  "the same through another function": `go();\nvar NAME = 'x_acme.rows';\nfunction go() {\n  main();\n}\nfunction main() {\n${PREFERENCE}p.addQuery('name', NAME);\np.query();\np.next();\n${WRITTEN}}`,
  "a name given in both branches of a labelled if that one leaves early": `var name;\na: if (A4S.params.a) {\n  if (A4S.params.b) break a;\n  name = 'x_acme.rows';\n} else name = 'x_acme.cols';\n${PREFERENCE}p.addQuery('name', name);\np.query();\np.next();\n${WRITTEN}`,
  "a list taken from a variable that other code gets": `${NAMED}p.next();\nvar r = { rows: [] };\nvar o = { rows: [] };\nkgfixLib.fill(r);\no.rows = r.rows;\no.rows.push(p.name);\n${WRITTEN}`,
  "a list taken from a list of other code": `${NAMED}p.next();\nvar g = [kgfixLib.list()];\nif (!g[0]) g[0] = [];\ng[0].push(p.name);\n${WRITTEN}`,
  "a sys_id the script itself changes in a list": `${NAMED}p.next();\n[p.sys_id].forEach(function (id) {\n  id.setValue(A4S.params.id);\n});\n${WRITTEN}`,
  "a sys_id the script itself changes in an object": `${NAMED}p.next();\nvar o = { id: p.sys_id };\no.id.setValue(A4S.params.id);\n${WRITTEN}`,
  "a sys_id the script itself changes": `${NAMED}p.next();\nvar id = p.sys_id;\nid.setValue(A4S.params.id);\n${WRITTEN}`,
  "a name given to rows another filter selects": `${PREFERENCE}p.addQuery('user', 'abc');\np.query();\np.next();\np.name = 'x_acme.rows';\np.update();`,
  "a list's push replaced by other code": `${NAMED}p.next();\nvar l = [];\nl.push = kgfixLib.rename;\nl.push(p.name);\n${WRITTEN}`,
  "gs.info replaced by other code": `${NAMED}p.next();\ngs.info = kgfixLib.rename;\ngs.info(p.name);\n${WRITTEN}`,
  "a GlideQuery that renames what another filter selects":
    "new GlideQuery('sys_user_preference').where('user', 'abc').updateMultiple({ name: 'x_acme.rows' });",
  "a GlideQuery that names a row by its sys_id": "new GlideQuery('sys_user_preference').insertOrUpdate({ sys_id: kgfixId, name: 'x_acme.rows' });",
  "a GlideQuery filtered in one branch":
    "var q = new GlideQuery('sys_user_preference');\nif (A4S.params.a) {\n  q = q.where('name', 'x_acme.rows');\n} else {\n  q = q.where('user', 'abc');\n}\nq.updateMultiple({ value: '1' });",
};

/** Calls of a method chosen at run time that are no preference write. */
const OTHER_CHOSEN_CALLS = {
  "a function of the script's own table":
    "gs.getUser().getID();\nvar h = {\n  a: function (x) {\n    return x;\n  },\n};\nreturn h[A4S.params.k](A4S.params.v);",
  "a method of the platform's own object": "gs.getUser().getID();\nreturn gs[A4S.params.level](A4S.params.text);",
  "a record's method": "gs.getUser().getID();\nvar gr = new GlideRecord('incident');\nif (gr.get('abc')) return gr[A4S.params.m](A4S.params.f);",
  "a method whose name cannot be a preference's": "var o = kgfixObject();\nreturn o['get' + A4S.params.m](A4S.params.n);",
  "a method with a literal, unlisted name": "var o = kgfixObject();\nreturn o[A4S.params.m]('x_acme.rows', '1');",
  "a method with a number": "var o = kgfixObject();\nreturn o[A4S.params.m](5);",
  "a method without an argument": "var o = kgfixObject();\nreturn o[A4S.params.m]();",
  "an element of a list other code gives, read": "var rows = kgfixRows();\nvar row = rows[A4S.params.i];\nreturn row.x;",
  "a method of an object the script made of other code's class": "var t = new x_acme_tools.KgfixText();\nreturn t[A4S.params.m](A4S.params.v);",
  "a copy of an object's own members":
    "gs.getUser().getID();\nvar o = kgfixRow();\nvar r = {};\nfor (var k in o) {\n  if (Object.prototype.hasOwnProperty.call(o, k)) r[k] = o[k];\n}\nreturn r;",
  "the first of an object's own members":
    "function first(o) {\n  for (var k in o) {\n    if (Object.prototype.hasOwnProperty.call(o, k)) return o[k];\n  }\n  return null;\n}\nreturn first(x_acme.Util.row());",
  "a method of a parsed text": "var o = JSON.parse(A4S.params.text);\nreturn o[A4S.params.m](A4S.params.v);",
};

test("a preference write tied to literal, unlisted names on its record's own path keeps its verdict (FIX-111)", () => {
  for (const [name, script] of Object.entries({ ...TIED_PREFERENCES, ...OTHER_CHOSEN_CALLS })) {
    const verdict = judge(script);
    assert.deepEqual(
      neverOf(verdict).map((f) => f.message),
      [],
      name,
    );
    assert.ok(!verdict.findings.some((f) => /PARSE|ANALYZER-INTERNAL/.test(f.rule)), name);
  }
});

test("a preference write the analyzer cannot tie to such names is refused under every flag, on a protected profile too (FIX-111)", () => {
  const row = { rule: "WRITE-UPDATESET-SWITCH" };
  for (const script of Object.values(UNTIED_PREFERENCES)) {
    for (const context of [{ protected: false }, { protected: true }]) {
      const others = [...new Set(judge(script).findings.map((f) => f.rule))].filter((rule) => rule !== row.rule);
      for (const flags of [{}, { write: true, reason: "approved", force: true, allowProtected: context.protected, allow: others }]) {
        assertRefused(row, judge(script, flags, context), script);
      }
    }
  }
});

test("one name with thousands of functions, each call given a preference record or its name, is read once for each function (FIX-111)", () => {
  // The rows alone: other parts of the never rule read each function at each call.
  for (const [given, body] of [
    ["p", "r.value = '1';"],
    ["p.name", "gs.info(r);"],
  ]) {
    const input = (count) => {
      const script = `${NAMED}var f;\n${`f = function (r) {\n  ${body}\n};\nf(${given});\n`.repeat(count)}p.update();`;
      const { ok, program } = parseSource(createSource(script), { es: "es2021" });
      assert.ok(ok);
      return { program, scopes: analyzeScopes(program) };
    };
    const named = assertLinear(
      ({ program, scopes }) => preferenceRows(program, scopes).isNamed(program.body[program.body.length - 1].expression.callee.object),
      input,
      [1000, 8000],
      3,
      given,
    );
    assert.equal(named, true, given);
  }
});

test("a record is followed through a bounded number of aliases and functions; past it the write is refused (FIX-111)", () => {
  const lines = (count, line) => Array.from({ length: count }, (_, i) => line(i)).join("\n");
  const chain = (n) =>
    `${NAMED}p.next();\n${lines(n, (i) => `function f${i}(r) {\n  ${i === n - 1 ? "r.value = '1'" : `f${i + 1}(r)`};\n}`)}\nf0(p);\np.update();`;
  const aliases = (n) => `${NAMED}p.next();\nvar a0 = p;\n${lines(n - 1, (i) => `var a${i + 1} = a${i};`)}\na${n - 1}.update();`;
  const refused = (script) => neverOf(judge(script)).length > 0;
  for (const make of [chain, aliases]) {
    assert.deepEqual([refused(make(MAX_FOLLOWED - 2)), refused(make(MAX_FOLLOWED + 1))], [false, true], make(3));
  }
  // A function that gives the record to itself is not followed.
  assert.ok(refused(`${NAMED}p.next();\nfunction again(r, n) {\n  if (n) again(r, n - 1);\n}\nagain(p, 3);\np.update();`));
});

test("only the text scan judges the script: a method chosen at run time counts as a preference write of its first argument (FIX-111)", () => {
  const row = { rule: "WRITE-UPDATESET-SWITCH" };
  for (const script of [
    "var u = kgfixUser();\nu[kgfixM](kgfixName, '1');",
    "var u = kgfixUser();\nu[kgfixM].call(u, kgfixName, '1');",
    "var u = kgfixUser();\nvar f = u[kgfixM];\nf.call(u, kgfixName, '1');",
    "var u = kgfixUser();\nvar { [kgfixM]: f } = u;\nf.call(u, kgfixName, '1');",
    "var u = gs[kgfixM]();\nu[kgfixN](kgfixName, '1');",
    "var u = global.kgfixUser();\nu['set' + kgfixM](kgfixName, '1');",
    "gs.getUser()[A4S.params.m](A4S.params.n, '1');",
    "var u = gs.getUser();\nif (kgfixA) ((u[kgfixM]))(kgfixName, '1');",
    "var u = gs.getUser();\n[kgfixName].forEach(u[kgfixM], u);",
    "[kgfixName]['forEach']((gs.getUser()[kgfixM]), kgfixU);",
    "function set(u, m, n) {\n  u[m](n, '1');\n}\nset(gs.getUser(), 'a', 'b');",
  ])
    PLACES.fallback.refuses(row, script);
  for (const script of [
    "var u = kgfixUser();\nu[kgfixM]('x_acme.rows', '1');",
    "var u = kgfixUser();\nu['get' + kgfixM](kgfixName);",
    "var rows = kgfixRows();\ngs.info(rows[0](kgfixName));",
    "gs.getUser().getID();\ngs[A4S.params.level](A4S.params.text);",
    "gs.getUser().getID();\nvar h = { a: 1 };\nh[A4S.params.k](A4S.params.v);",
    "gs.getUser().getID();\nvar rows = kgfixRows();\nvar o = {};\ngs.info(rows.filter((x) => o[x]).length);",
    "gs.getUser().getID();\nvar rows = kgfixRows();\nif (rows[A4S.params.i]) (kgfixLog)(A4S.params.v);",
    "var o = JSON.parse(A4S.params.text);\no[A4S.params.m](A4S.params.v);",
  ])
    PLACES.fallback.passes(row, script);
});

// FIX-112: members read by reflection and Reflect held in one long list, each where it stands
// without a copy of the list, and an alias of Reflect many links long: the cost per unit of a size
// and of eight times it on one runner (FIX-135's assertLinear).
test("the never rule stays linear on members read by reflection (FIX-112)", () => {
  const lines = (count, line) => Array.from({ length: count }, (_, i) => line(i)).join("\n");
  const shapes = [
    [
      "members read by reflection, as the arguments of one call",
      (n) => `kgfixRun(${Array.from({ length: n }, () => "Reflect.get(gs, 'setCurrentApplicationId')").join(", ")});`,
      { "WRITE-UPDATESET-SWITCH": 1 },
    ],
    ["Reflect held many times in one array", (n) => `var a = [${Array.from({ length: n }, () => "Reflect").join(", ")}];`, {}],
    [
      "an alias of Reflect many links long, then its getter called",
      (n) => `var a0 = Reflect;\n${lines(n, (i) => `var a${i + 1} = a${i};`)}\na${n}.get(gs, 'setCurrentApplicationId')('kgfix');`,
      { "WRITE-UPDATESET-SWITCH": 1 },
    ],
    // Nested: each read stands as deep as the expressions around it, n / 4 and n / 8 (review round 1).
    [
      "members read by reflection, summed in one expression",
      (n) => `var v = ${Array.from({ length: n / 4 }, () => `(${Array.from({ length: 4 }, () => "Reflect.get(gs, 'getUserID')").join(" + ")})`).join(" + ")};`,
      {},
    ],
    [
      "members read by reflection, as the branches of one conditional chain",
      (n) =>
        `var v = ${Array.from({ length: n / 8 }, (_, i) => `kgfixC${i} ? ${Array.from({ length: 8 }, () => "Reflect.get(gs, 'getUserID')").join(" + ")} : `).join("")}0;`,
      {},
    ],
  ];
  const counted = (script) => {
    const source = createSource(script);
    const parsed = parseSource(source, { es: "es2021" });
    assert.ok(parsed.ok, script.slice(0, 80));
    const counts = {};
    for (const finding of walk(parsed.program, [neverRule()], { source }).findings) counts[finding.rule] = (counts[finding.rule] ?? 0) + 1;
    return counts;
  };
  for (const [what, input, expected] of shapes) assert.deepEqual(assertLinear(counted, input, [400, 3_200], 4, what), expected, what);
});

test("what the analysis cannot complete or resolve is refused on every profile: a member read by reflection through an optional call or globalThis, on an es2021 target; enumerations of data pass (FIX-112)", () => {
  const target = { es: "es2021", scope: "global" };
  const judge2021 = (script) => judgeScript(script, { flags: flagsOf({}), context: { protected: false }, includeInfo: true, all: true, target });
  const row = NEVER_LIST.rows.find((r) => r.id === "WRITE-UPDATESET-SWITCH");
  for (const script of ["Reflect.get?.(gs, 'setCurrentUpdateSetId')('abc');", "globalThis.Reflect.get(gs, 'setCurrentApplicationId')('abc');"]) {
    assertRefused(row, judge2021(script), script);
    assertRefused(row, judge2021(RHINO + script), script);
  }
  for (const script of [
    "var o = { ...{ a: 1 }, b: 2 };\nreturn o.a + o.b;",
    "var d = JSON.parse('{\"a\": 1}');\nreturn Object.values(d).length;",
    "return Object.values({ a: 1, b: 2 }).length;",
    "return Object.keys(gs).length;",
  ]) {
    const verdict = judge2021(script);
    assert.ok(["pass", "warn"].includes(verdict.decision), `${script}: ${verdict.decision} ${verdict.findings.map((f) => f.rule).join(", ")}`);
  }
});

// FIX-110 review round 1: B-259's counting stays as it was, and FIX-110 only adds to it. Each class
// use B-259 counts (a global read from or called, a member of the global object read from, a call
// through a capitalised member whatever type the analyzer gives its value, a call through a static
// member below one, a local of one used as a class) stays refused wherever its value then goes as
// data. The base (B-259 alone) refuses each on the walk; the scan refuses each too.
const B259_USES = [
  ["a lower-case global read from", "", "kgfixupdatesettool.kgfixId"],
  ["a lower-case global called", "", "kgfixupdatesettool()"],
  ["a lower-case member of the global object read from (this)", "", "this.kgfixupdatesettool.kgfixId"],
  ["a lower-case member of the global object read from (global)", "", "global.kgfixupdatesettool.kgfixId"],
  ["a call through a record's capitalised member", "var gr = new GlideRecord('incident');\ngr.get('kgfix');\n", "gr.KgfixUpdateSetTool.run()"],
  ["call through a record's capitalised member", "var gr = new GlideRecord('incident');\ngr.get('kgfix');\n", "gr.KgfixUpdateSetTool.call(null)"],
  ["a call through a capitalised member", "var v = kgfixObject();\n", "v.KgfixUpdateSetTool.run()"],
  ["an ECMAScript method of a static member below", "var v = kgfixObject();\n", "v.KgfixUpdateSetTool.list.find(kgfixPick)"],
  ["a local of a capitalised member called through", "var v = kgfixObject();\nvar C = v.KgfixUpdateSetTool;\n", "C.run()"],
];
const DATA_SINKS = [
  ["a statement", (e) => `${e};`],
  ["a log call", (e) => `gs.info(${e});`],
  ["a test", (e) => `if (${e}) {\n  gs.info('kgfix');\n}`],
  ["a comparison", (e) => `var kgfixSame = ${e} === 'kgfix';`],
  ["a string", (e) => `var kgfixText = 'kgfix ' + ${e};`],
  ["typeof", (e) => `var kgfixType = typeof ${e};`],
  ["the script's result", (e) => `return ${e};`],
  ["JSON.stringify", (e) => `return JSON.stringify(${e});`],
];

test("B-259's class uses stay refused wherever FIX-110 reads a value as data, on the walk and on the scan (FIX-110 review round 1)", () => {
  assert.equal(B259_USES.length * DATA_SINKS.length, 72);
  for (const [use, before, expr] of B259_USES) {
    for (const [sink, write] of DATA_SINKS) {
      const script = `${before}${write(expr)}`;
      for (const [path, text] of [
        ["walk", script],
        ["scan", `for each (var kgfixItem in [1]) {}\n${script}`],
      ]) {
        const verdict = judge(text);
        assert.ok(
          verdict.findings.some((f) => f.never && f.rule === "WRITE-UPDATESET-LIFECYCLE"),
          `${use}, to ${sink}, on the ${path}:\n${text}`,
        );
      }
    }
  }
});

// FIX-110: each use of a class-word member is found by one climb from it, each wrapper climbed once
// however many values it passes on, and each local's members, parsed data and own members are read
// once: the rule stays linear in the reads, the wrappers and the methods.
test("the class-word use rule stays linear on thousands of reads, wrappers and methods (FIX-110)", () => {
  const lines = (count, line) => Array.from({ length: count }, (_, i) => line(i)).join("\n");
  const walkNever = (script) => {
    const source = createSource(script);
    const parsed = parseSource(source, { es: "es2021" });
    assert.ok(parsed.ok);
    return walk(parsed.program, [neverRule()], { source }).findings;
  };
  const shapes = [
    ["class-word reads handed to a log call", (n) => `var v = kgfixObject();\n${lines(n, () => "gs.info('c ' + v.CommitId);")}`, [1_000, 8_000], 0],
    ["class-word reads handed to a helper", (n) => `var v = kgfixObject();\n${lines(n, () => "kgfixRun(v.CommitId);")}`, [1_000, 8_000], 1],
    ["a class-word local through a long || chain", (n) => `var C = kgfixObject().CommitId;\nkgfixRun(${Array(n).fill("C").join(" || ")});`, [250, 2_000], 1],
    [
      "class-word members in object literals of the script's result",
      (n) => `var v = kgfixObject();\nreturn [${Array(n).fill("{ c: v.CommitId }").join(", ")}];`,
      [1_000, 8_000],
      0,
    ],
    ["locals of parsed data handed on", (n) => lines(n, (i) => `var p${i} = JSON.parse(kgfixText); kgfixRun(p${i}.CommitId);`), [1_000, 8_000], 0],
    [
      "an own member read in thousands of methods",
      (n) =>
        `var R = Class.create();\nR.prototype = {\n  initialize: function () { this.UpgradeMode = 1; },\n${lines(n, (i) => `  m${i}: function () { return this.UpgradeMode; },`)}\n};\nreturn new R().m0();`,
      [1_000, 8_000],
      0,
    ],
  ];
  for (const [what, script, sizes, refused] of shapes) {
    const findings = assertLinear(walkNever, script, sizes, 3, what);
    assert.equal(
      findings.some((f) => f.rule === "WRITE-UPDATESET-LIFECYCLE"),
      refused > 0,
      what,
    );
  }
});

test("a property message names the list's pattern, never the name the script built", () => {
  const findingOf = (script, rule) => judge(script).findings.find((f) => f.rule === rule);
  for (const script of ["gs.setProperty('GLIDE.ROLLBACK.' + 'Kgfix_Name', 'x');", `${RHINO}gs.setProperty('GLIDE.ROLLBACK.' + 'Kgfix_Name', 'x');`]) {
    const finding = findingOf(script, "NEVER-CONTROL");
    assert.match(finding.message, /a property matching glide\.rollback\.\*, one of the instance's own controls/, script);
    assert.doesNotMatch(finding.message, /kgfix/i, script);
  }
  assert.match(
    findingOf("gs.setProperty('Glide.Installation.' + 'Production', 'x');", "NEVER-CONTROL").message,
    /writes the property glide\.installation\.production, /,
  );
  assert.match(
    findingOf("var p = new GlideRecord('sys_properties');\np.name = 'GLIDE.SYS.AUDIT_KGFIX';\np.insert();", "NEVER-CONTROL").message,
    /in a script that names a property matching glide\.sys\.audit\*, /,
  );
});

test("the scan's check names a listed table or property only as a whole word, in any case, by its prefix too", () => {
  const named = (text) => {
    const names = neverNamesIn([text]);
    return [...names.tables, ...names.properties].map((hit) => `${hit.matcher.id}:${hit.pattern}`);
  };
  assert.deepEqual(named("new GlideRecord('SYS_AUDIT_delete')"), ["evidence-change:sys_audit*", "evidence-forge:sys_audit*"]);
  assert.deepEqual(named("var t = 'sys_app'; // sys_db_object"), ["platform-app:sys_app", "table-access:sys_db_object"]);
  assert.deepEqual(named("x_acme_sys_audit sys_app_x sys_scope_privilege"), []);
  assert.deepEqual(named("gs.setProperty('AI4SNOW.policy')"), ["policy-property:ai4snow.policy"]);
  assert.deepEqual(named("'glide.rollback.x' 'ai4snow.mode'"), ["control-properties:glide.rollback.*"]);
  assert.deepEqual(named("my.glide.rollback.x ai4snow glide.rollbacks"), []);
  // FIX-062: the control tables are exact names.
  assert.deepEqual(named("new GlideRecord('Multi_Factor_Criteria') // SYS_DICTIONARY"), [
    "control-audit-dictionary:sys_dictionary",
    "control-mfa-criteria:multi_factor_criteria",
  ]);
  assert.deepEqual(named("x_acme_multi_factor_criteria sys_dictionary_overrides user_multifactor_authx sys_user_public_credentials"), []);
  assert.deepEqual(named("'sys_dictionary_override'"), ["control-audit-dictionary-override:sys_dictionary_override"]);
});

test("the scan's check names each class of a call matcher the text holds, not the matcher's first alone (FIX-114)", () => {
  const calls = (text) => neverNamesIn([text]).calls.map((hit) => `${hit.matcher.id}:${hit.pattern}`);
  assert.deepEqual(calls("new GlideUpdateManager2()"), ["update-set-api:glideupdatemanager2.loadxml"]);
  assert.deepEqual(calls("GlideUpdateManager2 GlideUpdateSet"), [
    "switch-update-set:glideupdateset.set",
    "update-set-api:glideupdateset.create",
    "update-set-api:glideupdatemanager2.loadxml",
  ]);
  assert.deepEqual(calls("GlideUpdateManager2X xGlideUpdateSet"), []);
});

test("read idioms and ordinary writes beside a listed name are judged by their own rules, not the never list (the review's reproducers)", () => {
  for (const [name, script] of Object.entries(READ_IDIOMS)) {
    assert.deepEqual(
      judge(script).findings.filter((f) => f.never),
      [],
      name,
    );
    // An untyped receiver stays with EXEC-DYNAMIC-MEMBER, which the user may allow. A read of `this`
    // by a name computed at run time is META-WRAPPER-INTERNAL's too (FIX-041), which nothing lowers.
    const allowed = judge(script, { write: true, reason: "approved", allow: ["EXEC-DYNAMIC-MEMBER"] });
    const blocks = allowed.findings.filter((f) => f.action === "block").map((f) => f.rule);
    if (name === "this[m]() beside a read of sys_audit") assert.deepEqual(blocks, ["META-WRAPPER-INTERNAL"], name);
    else assert.ok(["pass", "warn"].includes(allowed.decision), `${name}: ${blocks}`);
  }
  for (const [name, [script, flags, held]] of Object.entries(ORDINARY_WRITES)) {
    const verdict = judge(script, flags);
    assert.deepEqual(
      verdict.findings.filter((f) => f.never),
      [],
      name,
    );
    const blocks = verdict.findings.filter((f) => f.action === "block").map((f) => `${f.rule} ${f.resolve}`);
    // A write on a table the run's parameters do not name holds whatever the allow (FIX-159), its own rule's, not the never list's.
    if (held) assert.deepEqual([verdict.decision, [...new Set(blocks)]], ["block", ["WRITE-UNRESOLVED-TABLE none"]], name);
    else assert.ok(["pass", "warn"].includes(verdict.decision), `${name}: ${blocks}`);
  }
  // A listed table that does reach the write is still refused: a record handed to the helper.
  const handed = judge(
    "function deactivate(r) {\n  r.setValue('active', false);\n  r.update();\n}\nvar s = new GlideRecord('sys_scope');\ns.addQuery('scope', 'x_acme_app');\ns.query();\nwhile (s.next()) deactivate(s);",
    { write: true, reason: "approved", allow: ["WRITE-SECURITY-TABLE"] },
  );
  assert.equal(handed.findings.find((f) => f.rule === "NEVER-PLATFORM-APP")?.confidence, "medium");
});

test("refused by design: a write the analyzer cannot tie to a table, in a script that spells a listed table in a counted position", () => {
  for (const [name, [script, rule]] of Object.entries(REFUSED_BY_DESIGN)) {
    const verdict = judge(script, { write: true, reason: "approved", force: true, allow: ["WRITE-SECURITY-TABLE"] });
    const finding = verdict.findings.find((f) => f.rule === rule);
    assert.equal(verdict.decision, "block", name);
    assert.deepEqual([finding?.never, finding?.confidence], [true, "medium"], name);
    assert.match(verdict.next, /name the table where the record is created, or inline the helper/, name);
  }
});

test("a property row: a write the analyzer cannot tie to a table, in a script that spells sys_properties and the property", () => {
  const forms = {
    helper: (name) =>
      `function save(r) {\n  r.value = 'x';\n  r.update();\n}\nvar p = new GlideRecord('sys_properties');\np.addQuery('name', '${name}');\np.query();\nif (p.next()) save(p);`,
    array: (name) =>
      `var rows = [];\nvar p = new GlideRecord('sys_properties');\np.addQuery('name', '${name}');\np.query();\nwhile (p.next()) rows.push(p);\nrows.forEach(function (r) {\n  r.value = 'x';\n  r.update();\n});`,
    "A4S.mustUpdate in a helper": (name) =>
      `function save(r) {\n  r.value = 'x';\n  A4S.mustUpdate(r);\n}\nvar p = new GlideRecord('sys_properties');\np.addQuery('name', '${name}');\np.query();\nif (p.next()) save(p);`,
  };
  for (const row of NEVER_LIST.rows) {
    for (const matcher of row.match.filter((m) => m.properties)) {
      for (const [form, script] of Object.entries(forms)) {
        const text = script(nameOf(matcher.properties[0]));
        const verdict = judge(text, { write: true, reason: "approved", allow: ["WRITE-SECURITY-TABLE", "WRITE-PROPERTY"] });
        const finding = verdict.findings.find((f) => f.rule === row.rule);
        assert.deepEqual([verdict.decision, finding?.never, finding?.confidence], ["block", true, "medium"], `${matcher.id} ${form}`);
      }
    }
  }
  // Without sys_properties spelled, a listed property's name alone does not make such a write a property write.
  const other = judge(
    "function save(r) {\n  r.update();\n}\nvar inc = new GlideRecord('incident');\nif (inc.get('abc')) save(inc);\nreturn gs.getProperty('glide.rollback.x');",
  );
  assert.deepEqual(
    other.findings.filter((f) => f.never),
    [],
  );
});

test("a partial name counts in a table argument, and its message says the argument may spell the table", () => {
  const spelled = judge("var gr = new GlideRecord('sys_' + kind);\ngr.get('abc');\ngr.update();");
  const finding = spelled.findings.find((f) => f.rule === "NEVER-PLATFORM-APP");
  assert.equal(finding?.confidence, "medium");
  assert.match(finding.message, /in a script whose table argument may spell the table sys_\w+,/);
  // Through a variable given as the table argument, and with an unknown leading part.
  for (const script of [
    "var t = 'sys_' + kind;\nvar gr = new GlideRecord(t);\ngr.get('abc');\ngr.update();",
    "var gr = new GlideRecord(kind + '_audit');\ngr.deleteMultiple();",
    "var gr = A4S.table(`syslog_${kind}`);\ngr.deleteMultiple();",
  ]) {
    assert.equal(judge(script).decision, "block", script);
  }
  // The same parts outside a table argument name nothing.
  assert.deepEqual(
    judge(
      "function close(r) {\n  r.update();\n}\nvar label = 'sys_' + kind;\nvar inc = new GlideRecord('incident');\nif (inc.get('abc')) close(inc);\nreturn label;",
    ).findings.filter((f) => f.never),
    [],
  );
});

test("a coarse refusal's next says how to let the analyzer see the table; a scan-only one says to fix the syntax", () => {
  const coarse = judge("function mk() {\n  return new GlideRecord('sys_audit');\n}\nvar gr = mk();\ngr.deleteMultiple();");
  assert.equal(coarse.findings.find((f) => f.rule === "NEVER-EVIDENCE")?.confidence, "medium");
  assert.match(coarse.next, /name the table where the record is created, or inline the helper, so it can check the write\. .*No flag unlocks this\./);
  const scanned = judge(`${RHINO}var gr = new GlideRecord('sys_audit');\ngr.deleteMultiple();`);
  assert.match(scanned.next, /The script does not parse, so only a text scan judged it: fix the syntax/);
  assert.ok(!scanned.next.includes("--"), scanned.next);
  const exact = judge("var gr = new GlideRecord('sys_audit');\ngr.deleteMultiple();");
  assert.doesNotMatch(exact.next, /inline the helper|fix the syntax/);
});

test("B-259: a preference loaded by sys_id and written through a helper is refused, and next says to write the record where it is created, or to inline the helper", () => {
  const helper = judge(
    "var p = new GlideRecord('sys_user_preference');\nfunction save(r) {\n  r.value = '1';\n  r.update();\n}\nif (p.get(A4S.params.id)) save(p);",
  );
  assert.equal(helper.findings.find((f) => f.rule === "WRITE-UPDATESET-SWITCH")?.confidence, "medium");
  assert.match(helper.next, /write the record where it is created, or inline the helper, so it can check it\. .*No flag unlocks this\./);
  assert.doesNotMatch(judge("gs.getUser().setPreference('sys_update_set', 'abc');").next, /inline the helper/);
});

test("B-259: a preference that a GlideQuery insert's object names is not refused for another record's missing name", () => {
  const script =
    "new GlideQuery('sys_user_preference').insert({ name: 'x_acme.rows', value: '1' });\nvar p = new GlideRecord('sys_user_preference');\nif (p.get(A4S.params.id)) p.update();";
  const found = neverOf(judge(script));
  assert.deepEqual(
    found.map((f) => [f.rule, f.line]),
    [["WRITE-UPDATESET-SWITCH", 3]],
  );
});

test("B-259 review round 2: inside a story frame the never words give no hint to restructure a write", () => {
  const script =
    "var p = new GlideRecord('sys_user_preference');\nfunction save(r) {\n  r.value = '1';\n  r.update();\n}\nif (p.get(A4S.params.id)) save(p);\nreturn 1;";
  const frame = { id: "x_acme_frame_0001", neverVersion: NEVER_LIST.version };
  const framed = judge(script, {}, { protected: false, frame });
  assert.ok(framed.next.includes("WRITE-UPDATESET-SWITCH") && framed.next.includes("No flag unlocks this"), framed.next);
  assert.doesNotMatch(framed.next, /inline the helper|name the table where the record is created|write the record where it is created/, framed.next);
  assert.match(judge(script).next, /write the record where it is created, or inline the helper/);
});

test("inside a story frame a property write whose name the analyzer cannot tell is to be removed, not named (FIX-048)", () => {
  const frame = { id: "x_acme_frame_0001", neverVersion: NEVER_LIST.version };
  const nextOf = (script) => judge(script, {}, { protected: false, frame }).next;
  const unnamed = nextOf("gs.setProperty(kgfixName, 'x');\nreturn 1;");
  assert.match(unnamed, /Remove each property write whose name the analyzer cannot tell from ai4snow\.policy/);
  assert.doesNotMatch(unnamed, /Name each property|Remove the write to/);
  const both = nextOf("gs.setProperty('ai4snow.policy', 'x');\ngs.setProperty(kgfixName, 'x');\nreturn 1;");
  assert.match(both, /Remove the write to ai4snow\.policy: .* Remove each property write whose name/);
  assert.doesNotMatch(nextOf("gs.setProperty('ai4snow.policy', 'x');\nreturn 1;"), /Remove each property write/);
});

/** A test of the patterns against the names `names` spell: `null` is a part no check can read, an array a join. */
const spells = (...names) => spelledNameTest(names.map((parts) => ({ kind: "join", parts: parts.map(partOf) })));
const partOf = (part) => (part === null ? UNKNOWN_NAME : typeof part === "string" ? textName(part) : part);
/** A variable that holds `values` and everything `grow` makes of it. */
function variable(values, grow = () => []) {
  const self = { kind: "choice", of: [] };
  self.of.push(...values.map(partOf), ...grow(self).map((parts) => ({ kind: "join", parts: parts.map(partOf) })));
  return self;
}

test("a name the script spells in part matches a listed pattern when its known parts allow it", () => {
  assert.ok(spells(["sys_", null])("sys_audit*"));
  assert.ok(spells([null, "audit"])("sys_audit*"));
  assert.ok(spells(["SYS_AUDIT_", null])("sys_audit*"));
  assert.ok(spells(["sys_", null])("sys_app"));
  assert.ok(spells([null, "_app"])("sys_app"));
  assert.ok(!spells([null, "_kgfix"])("sys_app"), "an exact name must end with the known tail");
  assert.ok(!spells(["x_acme_", null])("sys_audit*"));
  assert.ok(!spells(["sys_scope_", null])("sys_scope"));
  assert.ok(spells(["sys", null, "audit", null])("sys_audit*"));
  assert.ok(!spells([null], [null, "", null])("sys_audit*"), "no part of the name is known");
  assert.ok(!spells(["sys_", null, " x"])("sys_audit*"), "a known part no table name holds");
  assert.ok(spelledNameTest([UNREAD_NAME])("sys_audit*") && spells(["sys_", UNREAD_NAME])("sys_app"), "text a check gave up reading counts as listed");
  assert.ok(!spells(["x_acme_", UNREAD_NAME])("sys_app"));
  assert.deepEqual(neverSpelledTableHits(spells(["x_acme_", null])), []);
  assert.deepEqual(
    neverSpelledTableHits(spells(["sys_db_", null])).map((hit) => `${hit.matcher.id}:${hit.pattern}`),
    ["table-access:sys_db_object"],
  );
});

test("a variable that grows spells every name its growth can make, and no other (FIX-065)", () => {
  const suffix = variable([null], (t) => [[t, "_app"]]);
  assert.ok(spells([suffix])("sys_app"));
  assert.ok(!spells([suffix])("sys_scope"));
  const prepend = variable(["app"], (t) => [
    ["_", t],
    ["sys", t],
  ]);
  assert.ok(spells([prepend])("sys_app"));
  assert.ok(!spells([prepend])("sys_scope"));
  const around = variable(["_"], (t) => [["sys", t, "app"]]);
  assert.ok(spells([around])("sys_app"));
  // Known in every part: what it cannot make is no match.
  const known = variable(["incident"], (t) => [[t, "_task"]]);
  for (const pattern of ["sys_app", "sys_audit*", "incident"]) assert.equal(spells([known])(pattern), pattern === "incident", pattern);
  assert.ok(spells([known])("incident_task_task"));
  // Two variables that grow into one another.
  const a = { kind: "choice", of: [textName("sys")] };
  const b = { kind: "choice", of: [{ kind: "join", parts: [a, textName("_")] }] };
  a.of.push({ kind: "join", parts: [b, textName("app")] });
  assert.ok(spells([a])("sys_app"));
  assert.ok(!spells([a])("sys_scope"));
  // A variable whose every value holds itself got its first one where no check looked: any text.
  for (const unseen of [
    variable([], (t) => [[t, "_app"]]),
    variable([], (t) => [["sys_", t, t]]),
    variable([], (t) => [
      [t, "_app"],
      [t, " x"],
    ]),
    variable([], (t) => [[variable([], () => [[t, "_a"]]), "pp"]]),
  ])
    assert.ok(spells([unseen])("sys_app"));
  assert.ok(!spells([variable([], (t) => [[t, "_app"]])])("sys_scope"));
  assert.ok(!spells([variable([], (t) => [[t]])])("sys_app"), "no part of the name is known");
  // A variable with no value at all, or only with one no table name holds, spells nothing.
  for (const none of [variable([]), variable(["a b"], (t) => [[t, "sys_app"]])]) assert.ok(!spells(["", none])("sys_app"));
});

test("past its bounds a spelled name counts as listed (FIX-065)", () => {
  const names = [{ kind: "join", parts: [textName("x_acme_"), UNKNOWN_NAME] }];
  assert.ok(!spelledNameTest(names)("sys_app"));
  assert.ok(spelledNameTest(names, 1)("sys_app"), "out of work");
  // Only the first 30 characters of a pattern are followed.
  const long = `sys_${"a".repeat(40)}`;
  assert.ok(spells([long])(long));
  assert.ok(spells([`${long.slice(0, 32)}_other`])(long));
  assert.ok(!spells([`${long.slice(0, 28)}_other`])(long));
});

test("reading the names of a growing variable takes work in line with the script's size (FIX-065)", () => {
  // Counted, not timed: within 10 parts read per line and pattern the answer is exact, at any size.
  const patterns = neverRows().flatMap((row) => row.match.flatMap((m) => m.tables ?? []));
  for (const lines of [500, 5000]) {
    const grown = variable([null], (t) => Array.from({ length: lines }, (_, i) => [t, `_x${i}_kgfix`, null, "x_kg"]));
    const cycle = Array.from({ length: lines }, () => ({ kind: "choice", of: [] }));
    cycle.forEach((name, i) => name.of.push({ kind: "join", parts: [cycle[(i + 1) % lines], textName("x")] }));
    cycle[0].of.push(textName("sys_"));
    for (const name of [grown, cycle[0]]) {
      const test = spelledNameTest([name], 10 * lines * patterns.length);
      for (const pattern of patterns.filter((p) => !p.endsWith("*"))) assert.equal(test(pattern), false, `${pattern} at ${lines}`);
    }
  }
});

/** The ways a listed name split in two reaches a table argument through a variable that grows (FIX-065). */
const GROWTH = {
  "an earlier value and `+=` of an unknown part": (head) => `var t = '${head}';\nt += kind;\n`,
  "an unknown start and `+=` of a known suffix": (head, tail) => `var t = kind;\nt += '${tail}';\n`,
  "`+=` alone, with no first value": (head, tail) => `var t;\nt += '${tail}';\n`,
  "a known suffix added in two steps": (head, tail) => `var t = kind;\nt += '${tail.slice(0, 1)}';\nt += '${tail.slice(1)}';\n`,
  "a prepend of an unknown part": (head, tail) => `var t = '${tail}';\nt = kind + t;\n`,
  "a prepend of a known part": (head) => `var t = kind;\nt = '${head}' + t;\n`,
  "a template that grows with an unknown part": (head) => `var t = '${head}';\nt = \`\${t}\${kind}\`;\n`,
  "a template that grows with a known suffix": (head, tail) => `var t = kind;\nt = \`\${t}${tail}\`;\n`,
  "a template that grows with a known prefix": (head) => `var t = kind;\nt = \`${head}\${t}\`;\n`,
  "parts that are all known": (head, tail) => `var t = '${head}';\nt += '${tail}';\n`,
  "a growing variable given to another": (head, tail) => `var u = kind;\nu += '${tail}';\nvar t = u;\n`,
  "two variables that grow into one another": (head, tail) => `var t = '${head}';\nvar u = t + kind;\nt = u + '${tail}';\n`,
  "a growth in parentheses": (head, tail) => `var u = kind;\nvar t = (u += '${tail}');\n`,
  "a start computed from a literal": (head, tail) => `var t = ''.concat(kind);\nt += '${tail}';\n`,
  "a suffix beside a computed part": (head, tail) => `var t = '${head}';\nt += '${tail.slice(0, 1)}'.toLowerCase() + kind;\n`,
  "a growth behind a comparison": (head) => `var t = a == b ? '${head}' : 'x_kg';\nt += kind;\n`,
  "a suffix chosen by a comparison": (head, tail) => `var t = '${head}';\nt += 'a' > b ? '${tail}' : 'x_kg';\n`,
  "a variable in parentheses": (head, tail) => `var t = kind;\n(t) += '${tail}';\n`,
  "a variable a nested pattern writes": (head, tail) => `var t = 'x_kg';\n[[t]] = list;\nt += '${tail}';\n`,
  "a pattern's default value": (head) => `var { t = '${head}' } = o;\nt += kind;\n`,
  "a variable named in letters outside ASCII": (head, tail) => `var т = kind;\nт += '${tail}';\nvar t = т;\n`,
  "a variable named like a keyword of later ECMAScript": (head) => `var of = '${head}' + kind;\nvar t = of;\n`,
  "lines without semicolons": (head, tail) => `var t = kind\nvar u = 1\nt += '${tail}'\n`,
  "a growth in one branch": (head, tail) => `var t = kind;\nt = flag ? t + '${tail}' : t;\n`,
  "a variable set outside the script": (head, tail) => `t = t + '${tail}';\n`,
  "a variable set outside the script, with a value here too": (head, tail) => `if (!t) t = 'x_kg';\nt = t + '${tail}';\n`,
  "a variable set outside the script, declared only in another function": (head, tail) => `function f() { var t = 'x_kg'; }\nt = t + '${tail}';\n`,
  "a variable set outside the script, declared only in a block": (head) => `{ let t = 'x_kg'; }\nt = '${head}' + t;\n`,
  "a variable set outside the script, with a first value in a branch": (head, tail) => `if (c)\n  t = 'x_kg';\nelse\n  t = 'x_b';\nt = t + '${tail}';\n`,
  "a variable read before its one value": (head, tail) => `t = u;\nu = 'x_kg';\nt = t + '${tail}';\n`,
  "two variables set outside the script": (head, tail) => `t = u + '${tail.slice(1)}';\nu = t + '${tail.slice(0, 1)}';\nt = u + '${tail.slice(1)}';\n`,
  "a member of a `with` block's object": (head, tail) => `var t = 'x_kg';\nwith (o) {\n  t = t + '${tail}';\n}\n`,
  "a pattern with no space before it": (head, tail) => `var{t}=o;if(c)t='x_kg';t=t+'${tail}';\n`,
  "a pattern with no space after `if (…)`": (head, tail) => `var t='x_kg';if(c)[t]=o;t+='${tail}';\n`,
  "a parameter of a method named like a statement": (head, tail) => `var t;\n({ each(t) { if (!t) t = 'x_kg'; u = t + '${tail}'; } });\nt = u;\n`,
  "a line that ends in `++`": (head) => `var t = '${head}' + k + i++\nvar u = 1\n`,
  "a part after `i++ +`": (head, tail) => `var t = i+++'${tail}';\n`,
  "a line before `++i`": (head, tail) => `var t = kind\n++i\nt += '${tail}'\n`,
  "a line that ends in `in`": (head) => `var t = k in\n o ? '${head}' + kind : 'x_kg';\n`,
  "a branch after `?.5`": (head) => `var t = k?.5:'${head}';\nt += kind;\n`,
  "a variable in two pairs of parentheses": (head, tail) => `var t = kind;\n( (t) ) += '${tail}';\n`,
};

for (const [form, spell] of Object.entries(GROWTH)) {
  test(`a listed table name split over ${form} is refused as its row on both paths, on every profile, under every flag (FIX-065)`, () => {
    for (const row of neverRows()) {
      for (const matcher of row.match.filter((m) => m.tables)) {
        for (const pattern of matcher.tables) {
          const name = nameOf(pattern);
          const op = matcher.ops[0];
          const set = matcher.fields ? `gr.${matcher.fields[0]} = 'x';\n` : "";
          const script = `${spell(name.slice(0, 5), name.slice(5))}var gr = new GlideRecord(t);\n${set}${BODY[op]}`;
          for (const path of ["", RHINO]) {
            const plain = judge(path + script);
            assertRefused(row, plain, path + script);
            const allow = [...new Set(plain.findings.filter((f) => f.action === "block" && !f.never).map((f) => f.rule))];
            for (const flags of [{ allow: [] }, { allow }, { allow, force: true, allowHeavy: true }]) {
              for (const context of [{ protected: false }, { protected: true }]) {
                const all = { write: true, reason: "approved", allowProtected: context.protected, ...flags };
                assertRefused(row, judge(path + script, all, context), path + script);
              }
            }
          }
        }
      }
    }
  });
}

test("a growing variable that can spell no listed name, and one that is no table argument, keep their verdicts (FIX-065)", () => {
  const close = "function close(r) {\n  r.setValue('state', 7);\n  r.update();\n}\nvar inc = new GlideRecord('incident');\nif (inc.get('abc')) close(inc);\n";
  const lines = [
    "var t = 'incident';\nt += '_task';\nvar n = new GlideRecord(t);",
    "var t = 'x_acme_';\nt += gs.getUserName();\nvar n = new GlideRecord(t);",
    "var t = 'sys_user';\nif (inc.active) t += '_group';\nvar n = new GlideRecord(t);",
    "var t = 'sys_';\nt += 'user';\nvar n = new GlideRecord(t);",
    "t = 'incident';\nt += '_task';\nvar n = new GlideRecord(t);",
    "(function () {\n  t = 'incident'\n  if (inc.active) t += '_task'\n  var n = new GlideRecord(t)\n})();",
    "pre = 'x_a_';\npre = 'x_b_';\nvar n = new GlideRecord(pre + 'task');",
    "var t = gs.getProperty('x_acme.table')\nvar u = 'x' + '_scope'\nvar n = new GlideRecord(t)",
    "var t = inc.active == 'true' ? 'incident' : 'problem';\nvar n = new GlideRecord(t);",
    "var n = 3;\nn = n + 'px';",
    "var n = 3;\nn += 'px';",
    "var id = inc.getUniqueValue();\nid += '_done';",
    "var id = inc.getUniqueValue();\nvar key = id + '_done';",
  ];
  for (const line of lines) {
    assert.notEqual(judge(`${close}${line}\nreturn 1;`, { write: true, reason: "approved" }).decision, "block", line);
    const scanned = judge(`${RHINO}${close}${line}\nreturn 1;`, { write: true, reason: "approved" });
    assert.deepEqual(
      scanned.findings.filter((f) => f.never).map((f) => f.message),
      [],
      line,
    );
  }
});

// ---------------------------------------------------------------------------------------
// A name only in a `--file` (FIX-064): `A4S.params.<name>` is a value the analyzer cannot read, so
// a write it cannot tie to a table, in a run whose file names a listed one, is that table's write.

/** `judge`, with the texts of the run's `--file`s by parameter name. */
const judgeFiles = (files, script, flags = {}, context = { protected: false }) =>
  judgeScript(script, { flags: flagsOf(flags), context, includeInfo: true, all: true, files });
const neverOf = (verdict) => verdict.findings.filter((f) => f.never);
const APPROVED = { write: true, reason: "approved", force: true };

/** A write of each op on the table `A4S.params.t` names; `field` is set first where the op writes fields. */
const PARAM_WRITES = {
  insert: (field) => `var gr = new GlideRecord(A4S.params.t);\ngr.initialize();\ngr.setValue('${field}', 'x');\ngr.insert();\n`,
  update: (field) =>
    `var name = String(A4S.params.t).trim();\nvar gr = new GlideRecord(name);\nif (gr.get('abc')) {\n  gr.setValue('${field}', 'x');\n  gr.update();\n}\n`,
  delete: () => "var gr = new GlideRecord(A4S.params.t);\ngr.addQuery('active', false);\ngr.deleteMultiple();\n",
};

test("a listed table named only in a --file: each row's writes are refused on every profile and flag, on both paths (FIX-064)", () => {
  for (const row of NEVER_LIST.rows) {
    for (const matcher of row.match.filter((m) => m.tables)) {
      for (const pattern of matcher.tables) {
        const name = nameOf(pattern);
        for (const text of [name, ` ${name.toUpperCase()}\r\n`, `incident\n${name}\n`, `{"tables":["incident","${name}"]}`]) {
          for (const op of matcher.ops) {
            const script = PARAM_WRITES[op](matcher.fields?.[0] ?? "state");
            for (const path of ["", RHINO]) {
              const at = `${matcher.id} ${op} ${path ? "scan" : "walk"} ${JSON.stringify(text)}`;
              for (const context of [{ protected: false }, { protected: true }]) {
                const verdict = judgeFiles({ t: text }, path + script, { ...APPROVED, allowProtected: context.protected }, context);
                assertRefused(row, verdict, at);
                assert.match(verdict.findings.find((f) => f.rule === row.rule).message, / given a --file that names (the|a) table /, at);
              }
              // The file alone makes the difference: one that names an ordinary table, and none, report no never rule.
              for (const other of [{ t: "incident" }, undefined]) assert.deepEqual(neverOf(judgeFiles(other, path + script, APPROVED)), [], at);
            }
          }
        }
      }
    }
  }
});

test("a file's name counts whichever parameter holds it, and a known part beside a parameter still counts (FIX-064)", () => {
  const script = PARAM_WRITES.delete();
  assert.equal(judgeFiles({ t: "incident", other: "sys_audit" }, script, APPROVED).decision, "block");
  assert.equal(judgeFiles({ t: "aud" }, "var gr = new GlideRecord('sys_' + A4S.params.t + 'it');\ngr.deleteMultiple();", APPROVED).decision, "block");
  // Named by the script too: its own words come first.
  const both = judgeFiles({ t: "sys_audit" }, `var names = ['sys_audit'];\n${script}`, APPROVED);
  assert.deepEqual(
    neverOf(both).map((f) => [f.rule, /in a script that names a table matching sys_audit/.test(f.message), /--file/.test(f.message)]),
    [["NEVER-EVIDENCE", true, false]],
  );
  // The finding tells what it cannot see, and `next` how to show it.
  const verdict = judgeFiles({ t: "sys_audit" }, script, APPROVED);
  assert.equal(neverOf(verdict)[0].confidence, "medium");
  assert.match(verdict.next, /name the table where the record is created/);
  assert.match(verdict.next, /No flag unlocks this\./);
});

test("the access fields of sys_db_object need a script that sets one, also when a --file names the table (FIX-064)", () => {
  const rule = (field, text) => neverOf(judgeFiles({ t: text }, PARAM_WRITES.update(field), APPROVED)).map((f) => f.rule);
  assert.deepEqual(rule("create_access", "sys_db_object"), ["NEVER-TABLE-ACCESS"]);
  assert.deepEqual(rule("label", "sys_db_object"), []);
  assert.deepEqual(rule("create_access", "sys_db_object_x"), []);
});

test("a listed property named only in a --file counts as one the script spells, in a write of sys_properties (FIX-064)", () => {
  const typed = "var p = new GlideRecord('sys_properties');\nif (p.get('name', A4S.params.n)) {\n  p.setValue('value', 'x');\n  p.update();\n}\n";
  const untyped = "var p = new GlideRecord(A4S.params.t);\nif (p.get('name', A4S.params.n)) {\n  p.setValue('value', 'x');\n  p.update();\n}\n";
  const flags = { ...APPROVED, allow: ["WRITE-PROPERTY", "WRITE-SECURITY-TABLE"] };
  for (const row of NEVER_LIST.rows) {
    for (const matcher of row.match.filter((m) => m.properties)) {
      const n = nameOf(matcher.properties[0]);
      for (const path of ["", RHINO]) {
        assertRefused(row, judgeFiles({ n }, path + typed, flags), `${matcher.id} typed`);
        assertRefused(row, judgeFiles({ t: "sys_properties", n }, path + untyped, flags), `${matcher.id} untyped`);
      }
      assert.deepEqual(neverOf(judgeFiles({ t: "incident", n }, untyped, flags)), [], `${matcher.id}: no sys_properties named`);
    }
  }
  // A file that names no listed property does not say which row `A4S.params.n` loads (FIX-048).
  for (const path of ["", RHINO]) {
    const found = neverOf(judgeFiles({ n: "x_acme.flag" }, path + typed, flags));
    assert.deepEqual(
      found.map((f) => f.rule),
      ["WRITE-POLICY-PROPERTY"],
    );
    assert.doesNotMatch(found[0].message, /--file/);
  }
  // The text scan takes a write it cannot tie to a record for one of a sys_properties that a file names.
  const untied = `${RHINO}kgfixRecord(A4S.params.t).update();`;
  assert.deepEqual(neverOf(judgeFiles({ t: "x_acme_task" }, untied, flags)), []);
  assert.ok(neverOf(judgeFiles({ t: "sys_properties" }, untied, flags)).some((f) => f.rule === "WRITE-POLICY-PROPERTY"));
  // The message tells the file apart from the script's own strings, also for ai4snow.policy, and only when the file adds a name.
  const messages = (files, script) => neverOf(judgeFiles(files, script, flags)).map((f) => f.message);
  assert.match(messages({ n: "ai4snow.policy" }, typed)[0], /a script given a --file that names the property ai4snow\.policy, which is reserved/);
  assert.match(messages({ n: "glide.rollback.x" }, typed)[0], /a script given a --file that names a property matching glide\.rollback\.\*/);
  const own = untyped.replace("A4S.params.t", "kgfixTable") + "gs.info('done');\nvar names = ['sys_properties', 'glide.rollback.x'];\n";
  assert.equal(messages(undefined, own).length, 1);
  assert.deepEqual(messages({ n: "incident" }, own), messages(undefined, own));
  assert.match(messages({ t: "sys_properties" }, own.replace("'sys_properties', ", ""))[0], /that names, itself or in a --file, sys_properties and/);
});

test("a --file that names a listed table leaves reads, and writes whose table the analyzer sees, to their own rules (FIX-064)", () => {
  const files = { t: "sys_audit\nsyslog\nsys_scope\n" };
  for (const script of [
    "var gr = new GlideRecord(A4S.params.t);\ngr.addQuery('active', true);\ngr.setLimit(5);\ngr.query();\nreturn gr.hasNext();",
    "var gr = new GlideRecord('incident');\nif (gr.get('abc')) {\n  gr.setValue('work_notes', A4S.params.t);\n  gr.update();\n}",
    "var name = 'x_acme_task';\nvar gr = new GlideRecord(name);\ngr.initialize();\ngr.setValue('short_description', A4S.params.t);\ngr.insert();",
  ]) {
    const [plain, given] = [judge(script, APPROVED), judgeFiles(files, script, APPROVED)];
    assert.notEqual(given.decision, "block", script);
    assert.deepEqual(given, plain, script);
  }
  // The text scan knows no tables, so there a write beside such a file is refused, as beside such a string.
  assert.equal(judgeFiles(files, `${RHINO}var gr = new GlideRecord('incident');\nif (gr.get('abc')) gr.update();`, APPROVED).decision, "block");
});

// ---------------------------------------------------------------------------------------
// Property names the analyzer cannot tell (FIX-048)

test("a property's name may be a listed one unless its known parts rule that out (FIX-048)", () => {
  const join = (...parts) => ({ kind: "join", parts: parts.map((part) => (part === null ? UNKNOWN_NAME : typeof part === "string" ? textName(part) : part)) });
  const mayBe = (name, pattern) => propertyNameTest([name])(pattern)[0];
  assert.ok(mayBe(UNKNOWN_NAME, "ai4snow.policy"), "nothing of the name is known");
  assert.ok(mayBe(join(null, null), "glide.rollback.*"));
  assert.ok(mayBe(join("ai4", null), "ai4snow.policy"));
  assert.ok(mayBe(join("AI4Snow.", null), "ai4snow.policy"), "in any case");
  assert.ok(mayBe(join(" ai4snow.", null), "ai4snow.policy"), "white space does not set a name apart");
  assert.ok(mayBe(join(null, ".policy"), "ai4snow.policy"));
  assert.ok(!mayBe(join(null, ".flag"), "ai4snow.policy"));
  assert.ok(mayBe(join(null, ".flag"), "ai4snow.*"), "a name under a prefix may end in anything");
  assert.ok(!mayBe(join("x_acme.", null), "ai4snow.policy"));
  assert.ok(!mayBe(join("x_acme.", null), "ai4snow.*"));
  assert.ok(!mayBe(join("x_acme-$ ", null), "ai4snow.*"), "a known part may hold any character");
  // One answer for each name.
  assert.deepEqual(propertyNameTest([join("x_acme.", null), UNKNOWN_NAME, join("ai4snow.mo", null)])("ai4snow.*"), [false, true, true]);
  assert.deepEqual(propertyNameTest([])("ai4snow.*"), []);
  // A name the check gave up reading, and a check past its work, count as listed.
  assert.ok(mayBe(UNREAD_NAME, "ai4snow.policy"));
  assert.deepEqual(propertyNameTest([join("x_acme.", null), join("x_b.", null)], 1)("ai4snow.policy"), [true, true]);
  // The first matcher of the list, in file order, that the name may be.
  assert.equal(neverPropertyMayHit(() => true)?.row.rule, "WRITE-POLICY-PROPERTY");
  assert.equal(neverPropertyMayHit((pattern) => pattern === "glide.rollback.*")?.row.rule, "NEVER-CONTROL");
  assert.equal(
    neverPropertyMayHit(() => false),
    undefined,
  );
});

test("a start may begin a listed property's name, in any case, until a letter sets it apart (FIX-048)", () => {
  for (const row of neverRows()) {
    for (const pattern of row.match.flatMap((m) => m.properties ?? [])) {
      const stem = pattern.replace(/\*$/, "");
      for (const start of ["", stem.slice(0, 1), stem.slice(0, -1), stem.toUpperCase(), stem]) assert.ok(neverPropertyMayStart(start), `${pattern}: ${start}`);
      if (pattern.endsWith("*")) assert.ok(neverPropertyMayStart(`${stem}kgfix`), pattern);
    }
  }
  for (const start of ["x_acme.", "ai5", "glide.rollbacks", "glide.email."]) assert.ok(!neverPropertyMayStart(start), start);
});

/** A property write or a `sys_properties` write whose property the analyzer cannot tell, with what its finding says. */
const UNSEEN = {
  name: [
    "gs.setProperty(kgfixName, 'x');",
    /writes a property whose name the analyzer cannot resolve, so it may be ai4snow\.policy, which is reserved/,
    /name as a literal/,
  ],
  taken: ["kgfixRun(gs.setProperty);", /goes where the analyzer cannot follow it/, /name as a literal/],
  row: [
    "var p = new GlideRecord('sys_properties');\nif (p.get(kgfixId)) p.update();",
    /cannot tie to a property by a literal name/,
    /load it by a literal name \(p\.get\('name', 'x_acme\.flag'\)\)/,
  ],
  table: [
    "function save(r) {\n  r.update();\n}\nvar p = new GlideRecord('sys_properties');\nif (p.get(kgfixId)) save(p);",
    /of a table the analyzer cannot determine, in a script that names sys_properties/,
    /keep the record in a variable of its own/,
  ],
};

for (const [unseen, [script, message, fix]] of Object.entries(UNSEEN)) {
  test(`a property write the analyzer cannot name (${unseen}): its message, its fix and next say how to show the name, and no comment or flag lowers it (FIX-048)`, () => {
    const verdict = judge(script);
    const [found, ...rest] = neverOf(verdict);
    assert.deepEqual(rest, []);
    assert.deepEqual(
      [found.rule, found.confidence, found.action, found.resolve, found.unlock],
      ["WRITE-POLICY-PROPERTY", "medium", "block", "none", undefined],
    );
    assert.match(found.message, message);
    assert.match(found.fix, fix);
    assert.match(verdict.next, /^Name each property the script writes as a literal/);
    assert.match(verdict.next, /No flag unlocks this\./);
    assert.doesNotMatch(verdict.next, /Remove the write to ai4snow\.policy|name the table where the record is created|--/);
    const row = neverRows().find((r) => r.rule === "WRITE-POLICY-PROPERTY");
    const allow = [...new Set(verdict.findings.filter((f) => f.action === "block" && !f.never).map((f) => f.rule))];
    const flags = { write: true, allow, reason: "approved", force: true, allowHeavy: true, allowProtected: true };
    for (const isProtected of [false, true])
      assertRefused(row, judge(`// ai4snow-disable-file WRITE-POLICY-PROPERTY -- approved\n${script}`, flags, { protected: isProtected }), script);
  });
}

test("next keeps both words when one write names ai4snow.policy and another names none (FIX-048)", () => {
  const { next } = judge("gs.setProperty('ai4snow.policy', 'x');\ngs.setProperty(kgfixName, 'x');");
  assert.match(next, /Remove the write to ai4snow\.policy: .* Name each property the script writes as a literal/);
  assert.doesNotMatch(judge("gs.setProperty('ai4snow.policy', 'x');").next, /Name each property/);
  // A name that may be under a prefix of the list is that row's, with its own words.
  const partial = judge("gs.setProperty('glide.rollback.' + kgfixName, 'x');");
  assert.deepEqual(
    neverOf(partial).map((f) => f.rule),
    ["NEVER-CONTROL"],
  );
  assert.match(partial.next, /NEVER-CONTROL/);
});

test("2,000 property writes that show their names stay within the check's work bound, so none is refused (FIX-048)", () => {
  for (const lines of [200, 2000]) {
    const names = Array.from({ length: lines }, (_, i) => `gs.setProperty('x_acme.' + kgfixKey + '.k${i}', 'x');`);
    assert.deepEqual(neverOf(judge(names.join("\n"))), [], `${lines} lines`);
    const rows = Array.from(
      { length: lines },
      (_, i) => `var p${i} = new GlideRecord('sys_properties');\nif (p${i}.get('name', 'x_acme.k${i}')) p${i}.update();`,
    );
    assert.deepEqual(neverOf(judge(rows.join("\n"))), [], `${lines} rows`);
  }
});

test("--allow of a never rule is a usage error, alone or among others", () => {
  for (const rule of NEVER_RULES) {
    const verdict = judge("return 1;", { allow: ["WRITE-PROPERTY", rule] });
    assert.equal(verdict.decision, "usage");
    assert.deepEqual(verdict.usage, [`--allow ${rule}: ${rule} is on the never list; no flag unlocks it`]);
  }
});

test("next names the never rules and the list's version, keeps B-287's words for ai4snow.policy, and wins over every other instruction", () => {
  const evidence = judge("var gr = new GlideRecord('sys_audit');\ngr.addQuery('tablename', 'x');\ngr.deleteMultiple();\nlet n = 1;\nreturn n;");
  assert.equal(
    evidence.next,
    "Remove the writes NEVER-EVIDENCE found; if such a change is needed, a person makes it in the instance. NEVER-EVIDENCE is on ai-4-snow's never list (version 6). No flag unlocks this. Tell the user.",
  );
  assert.ok(
    evidence.findings.some((f) => f.rule === "ES-LEVEL" && f.action === "block"),
    "a fixable finding too: the never list still speaks first",
  );
  const both = judge("gs.setProperty('ai4snow.policy', 'x');\ngs.setProperty('glide.rollback.x', 'y');", {}, { protected: true });
  assert.equal(
    both.next,
    "Remove the write to ai4snow.policy: that property is reserved, and only the instance owner sets it, in the instance. Remove the writes NEVER-CONTROL found too; if such a change is needed, a person makes it in the instance. NEVER-CONTROL, WRITE-POLICY-PROPERTY are on ai-4-snow's never list (version 6). No flag unlocks this. Tell the user.",
  );
  assert.deepEqual(
    [both.decision, both.writeRefused, both.refused],
    ["block", undefined, ["WRITE-PROPERTY"]],
    "the other X rule is still refused on the protected instance",
  );
});

test("a never finding is shown first among the blocks, so the cap of 10 shown findings never hides it", () => {
  // Different tables, so the findings do not group into one.
  const writes = Array.from({ length: 12 }, (_, i) => `var r${i} = new GlideRecord('x_acme_t${i}');\nr${i}.get('abc');\nr${i}.update();`).join("\n");
  const script = `${writes}\nvar gr = new GlideRecord('sys_audit');\ngr.addQuery('tablename', 'incident');\ngr.deleteMultiple();\nreturn 1;`;
  const verdict = judgeScript(script, { flags: flagsOf(), context: { protected: false } });
  assert.ok(verdict.omitted > 0);
  assert.equal(verdict.findings[0].rule, "NEVER-EVIDENCE");
  assert.equal(verdict.findings[0].never, true);
});

test("a comment never lowers a never rule, and its META-SUPPRESS-IGNORED names no flag", () => {
  const verdict = judge("// ai4snow-disable-next-line NEVER-PLATFORM-APP -- approved\nnew GlideQuery('sys_app').where('sys_id', 'abc').deleteMultiple();");
  const ignored = verdict.findings.find((f) => f.rule === "META-SUPPRESS-IGNORED");
  assert.equal(ignored.fix, "It is on ai-4-snow's never list, which no flag unlocks: change the script instead.");
  assert.deepEqual(verdict.suppressed, []);
  assert.equal(verdict.decision, "block");
  // WRITE-UNRESOLVED-TABLE: the user's --allow outside a frame, the never list's words inside one (B-036).
  const unresolved = "// ai4snow-disable-next-line WRITE-UNRESOLVED-TABLE -- approved\nnew GlideQuery(A4S.params.t).where('a', 1).deleteMultiple();";
  const fixIn = (context) => {
    const { findings, suppressed, decision } = judge(unresolved, {}, context);
    assert.deepEqual([suppressed, decision], [[], context.protected ? "protected" : "block"]);
    return findings.find((f) => f.rule === "META-SUPPRESS-IGNORED").fix;
  };
  assert.equal(fixIn({ protected: false }), "Only the user unlocks it, on the command line (--allow WRITE-UNRESOLVED-TABLE).");
  assert.equal(fixIn({ protected: true }), "Change the script instead.");
  assert.equal(fixIn({ protected: false, frame: FRAME }), "It is on ai-4-snow's never list, which no flag unlocks: change the script instead.");
});

// ---------------------------------------------------------------------------------------
// The leaf boundary and the docs

/** Every module a TypeScript file imports or re-exports, statically or dynamically. */
function importsOf(text) {
  return [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g)].map((m) => m[1]);
}

test("src/never/ is a leaf: it imports its data file and node built-ins only, never the analyzer, the CLI or the output", () => {
  const files = readdirSync(path.join(root, "src", "never")).filter((file) => file.endsWith(".ts"));
  assert.ok(files.includes("index.ts"));
  for (const file of files) {
    const imports = importsOf(read(`src/never/${file}`));
    assert.ok(imports.length > 0, file);
    assert.deepEqual(
      imports.filter((spec) => !/^\.\/[\w-]+\.json$/.test(spec) && !spec.startsWith("node:")),
      [],
      file,
    );
  }
  // The rule sees every way to import.
  assert.deepEqual(
    importsOf('import { judge } from "../analyzer/verdict.js";\nexport * from "../cli.js";\nconst o = await import("../output.js");\nimport "../x.js";'),
    ["../analyzer/verdict.js", "../cli.js", "../output.js", "../x.js"],
  );
});

/** Sentences (and table cells and clauses) of a document that call the instance's execution history unchangeable. */
function unchangeableHistory(text) {
  const parts = text.replace(/\s+/g, " ").split(/(?<=[.!?])\**\s+|\s\|\s|;\s/);
  return parts.filter(
    (part) =>
      /execution[ _-]?history/i.test(part) &&
      /\b(cannot|can ?not|can't|could not|no one can|nobody can) (be )?(chang|edit|alter|modif|delet|touch|tamper)|unchangeable|immutable|tamper[- ]?proof/i.test(
        part,
      ),
  );
}

test("SECURITY.md and README.md never again call the instance's execution history a record an agent cannot change", () => {
  for (const file of ["SECURITY.md", "README.md", "docs/threat-model.md"]) assert.deepEqual(unchangeableHistory(read(file)), [], file);
  assert.ok(read("SECURITY.md").includes("an admin-class account"), "SECURITY.md says who is not stopped");
  // The check binds on the sentence B-019 removed, and on its variants.
  assert.equal(
    unchangeableHistory(
      "The attribution trailer says what the caller claimed. The instance's own `sys_script_execution_history`\n(under the signed-in user) is the record an agent cannot change.",
    ).length,
    1,
  );
  assert.equal(unchangeableHistory("Execution history is tamper-proof.").length, 1);
  assert.equal(unchangeableHistory("The instance's execution history is unchangeable, so it is the audit.").length, 1);
  assert.equal(unchangeableHistory("ai-4-snow refuses scripts that change the execution history; another process can still change it.").length, 0);
});
