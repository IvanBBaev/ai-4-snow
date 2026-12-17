// The never list's tests that FIX-154 adds or extends, and the tests of every row in each place, which
// FIX-154's control rows multiply (FIX-154; moved byte-identically from test/never-list.test.js so that each
// file stays within Node 22's per-file test time on the coverage leg; FIX-222 splits the rest).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { judgeScript } from "../build/analyzer/verdict.js";
import { neverCopy } from "../build/prelude/never.js";
import { openSchema } from "../build/knowledge/schema.js";
import { writeKnowledge } from "../build/knowledge/store.js";
import { plausible } from "./support/knowledge.mjs";
import { closeBeforeCleanup, tempDir } from "./support/tmp.mjs";
import {
  NEVER_LIST,
  NEVER_RULES,
  isNeverFieldTable,
  neverFieldsTaken,
  neverListProblems,
  neverNamesIn,
  neverPropertyHit,
  neverPropertyMentions,
  neverRows,
  neverRules,
  neverTableHits,
  validateNeverList,
} from "../build/never/index.js";
import { BEFORE_CASES, BODY, FRAME, PLACES, RHINO, applies, contextOf, fieldOf, flagsOf, judge, nameOf } from "./never-list-places.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(path.join(root, file), "utf8");

// B-259 at B-034's seam: before() reads no matcher without tables or properties. The copy carries
// each, and a run whose targets name what they cover, beside every neighbour of the place, runs.
test("before() leaves every matcher without tables or properties alone: the copy carries it, and the run runs", () => {
  const everywhere = NEVER_LIST.rows.filter((row) => row.scope === "everywhere");
  const alone = everywhere.flatMap((row) => row.match.filter((matcher) => !PLACES.before.applies(matcher)).map((matcher) => ({ row, matcher })));
  assert.deepEqual(
    alone.map(({ matcher }) => matcher.id),
    [
      "control-scripting-governance-records",
      "control-mfa-exemption-records",
      "switch-update-set",
      "switch-application",
      "switch-preferences",
      "update-set-api",
      "update-set-classes",
    ],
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
    // A target names its table, not its records: the tables of the named control records run (FIX-154).
    tables: [
      ...neighbours.flatMap((t) => t.tables),
      { table: "sys_user_preference", ops: ["insert", "update", "delete"] },
      { table: "sys_user_grmember", ops: ["insert", "update", "delete"] },
      { table: "sysauto_script", ops: ["update"] },
    ],
    properties: [...neighbours.flatMap((t) => t.properties), "sys_update_set", "apps.current_app", "updateSetForScope.x_kg_app"],
  });
});

// ---------------------------------------------------------------------------------------
// The data file

test("the shipped list is valid, at version 8, frozen, and its rows are the nine the story spec names: seven everywhere, two inside a frame", () => {
  assert.deepEqual(neverListProblems(JSON.parse(read("src/never/never-v1.json"))), []);
  assert.equal(NEVER_LIST.version, 8);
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
      const names = matcher.tables ?? matcher.properties ?? matcher.calls ?? matcher.preferences ?? matcher.classWords ?? matcher.records ?? matcher.ops;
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
  const matcherOf = (list, id) => list.rows.flatMap((row) => row.match).find((matcher) => matcher.id === id);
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
      /rows\[2\]\.match\[0\] must have exactly one of tables, properties, unresolvedTable, calls, preferences, classWords and records/,
    ],
    [
      (l) => delete l.rows[3].match[0].tables,
      /rows\[3\]\.match\[0\] must have exactly one of tables, properties, unresolvedTable, calls, preferences, classWords and records/,
    ],
    // B-259's kinds: calls, preferences and class words.
    [(l) => (l.rows[5].match[0].calls = ["GlideUpdateSet.set"]), /calls\[0\] "GlideUpdateSet\.set" is not lower case/],
    [(l) => (l.rows[5].match[0].calls = ["glideupdateset"]), /calls\[0\] "glideupdateset" is not class\.method/],
    [(l) => (l.rows[5].match[0].calls = ["glideupdateset.set", "glideupdateset.set"]), /calls\[1\] "glideupdateset\.set" is a duplicate/],
    [(l) => (l.rows[6].match[2].except = ["*"]), /except\[0\] "\*" is not class\.method/],
    [(l) => (l.rows[0].match[0].except = ["glideupdateset.get"]), /rows\[0\]\.match\[0\]\.except belongs to a calls matcher/],
    [(l) => (l.rows[5].match[2].nameAtRunTime = "yes"), /rows\[5\]\.match\[2\]\.nameAtRunTime must be true or false/],
    [(l) => (l.rows[5].match[2].preferences = ["Sys_Update_Set"]), /preferences\[0\] "Sys_Update_Set" is not lower case/],
    [(l) => (l.rows[5].match[2].ops = ["update"]), /rows\[5\]\.match\[2\]\.ops belongs to a tables matcher/],
    [(l) => (l.rows[6].match[3].classWords = ["Update Set"]), /classWords\[0\] "Update Set" is not a lower-case word/],
    [(l) => (l.rows[6].match[3].classWords = []), /classWords must be a non-empty array/],
    [
      (l) => (l.rows[6].match[3].properties = ["x"]),
      /rows\[6\]\.match\[3\] must have exactly one of tables, properties, unresolvedTable, calls, preferences, classWords and records/,
    ],
    [(l) => (l.rows[0].match[0].ops = ["insert"]), /rows\[0\]\.match\[0\]\.ops belongs to a tables matcher/],
    // The third kind (B-036): `unresolvedTable`, true, with ops, and nothing of the other two.
    [(l) => (l.rows[7].match[0].unresolvedTable = false), /rows\[7\]\.match\[0\]\.unresolvedTable must be true/],
    [
      (l) => (l.rows[7].match[0].tables = ["x_acme"]),
      /rows\[7\]\.match\[0\] must have exactly one of tables, properties, unresolvedTable, calls, preferences, classWords and records/,
    ],
    [(l) => delete l.rows[7].match[0].ops, /rows\[7\]\.match\[0\]\.ops must be a non-empty array/],
    [(l) => (l.rows[7].match[0].fields = ["access"]), /rows\[7\]\.match\[0\]\.fields belongs to a tables matcher/],
    [(l) => (l.rows[3].match[0].fieldNamedAtRunTime = true), /fieldNamedAtRunTime needs fields/],
    [(l) => (l.rows[4].match[0].fields = ["Create_Access"]), /fields\[0\] "Create_Access" is not a lower-case field name/],
    // FIX-154: a table matcher's `except`, the customer's own tables, and the fourth kind of B-259's, `records`.
    [(l) => (matcherOf(l, "control-mfa-family").except = ["sys_audit"]), /except\[0\] "sys_audit" is a table none of the matcher's patterns matches/],
    [(l) => (matcherOf(l, "control-mfa-family").except = ["mfa_*"]), /except\[0\] "mfa_\*" is one of the matcher's own patterns/],
    // Review round 1: a prefix that takes every table of another of the matcher's patterns empties it.
    [
      (l) => {
        const m = matcherOf(l, "control-adaptive-auth-family");
        m.tables = ["sys_auth_*", "sys_auth_policy_*"];
        m.except = ["sys_auth_p*"];
      },
      /except\[0\] "sys_auth_p\*" takes every table of the matcher's pattern sys_auth_policy_\*, so that pattern would match nothing/,
    ],
    [
      (l) => {
        const m = matcherOf(l, "control-adaptive-auth-family");
        m.tables = ["sys_auth_*", "sys_auth_x"];
        m.except = ["sys_auth_x*"];
      },
      /except\[0\] "sys_auth_x\*" takes every table of the matcher's pattern sys_auth_x,/,
    ],
    [(l) => (matcherOf(l, "control-audit-family").except = ["SYS_Dictionary"]), /except\[0\] "SYS_Dictionary" is not lower case/],
    [(l) => (matcherOf(l, "control-audit-family").except = []), /except must be a non-empty array/],
    [(l) => (matcherOf(l, "control-ip-restriction").tables = ["x_kg_rows"]), /tables\[0\] "x_kg_rows" names a table of the customer's own/],
    [(l) => (matcherOf(l, "control-mfa-family").tables[0] = "u_*"), /tables\[0\] "u_\*" names a table of the customer's own/],
    [(l) => (matcherOf(l, "control-mfa-exemption-records").records = ["MFA Exempted"]), /records\[0\] "MFA Exempted" is not lower case/],
    [(l) => (matcherOf(l, "control-mfa-exemption-records").records = [" mfa exempted"]), /records\[0\] " mfa exempted" is not a printable name/],
    [(l) => (matcherOf(l, "control-mfa-exemption-records").records = ["mfa  exempted"]), /records\[0\] "mfa  exempted" is not a printable name/],
    [(l) => (matcherOf(l, "control-mfa-exemption-records").records = []), /records must be a non-empty array/],
    [
      (l) => (matcherOf(l, "control-mfa-exemption-records").recordTables = ["x_kg_members"]),
      /recordTables\[0\] "x_kg_members" names a table of the customer's own/,
    ],
    [(l) => delete matcherOf(l, "control-mfa-exemption-records").recordTables, /recordTables must be a non-empty array/],
    [(l) => delete matcherOf(l, "control-mfa-exemption-records").ops, /ops must be a non-empty array/],
    [(l) => (matcherOf(l, "control-mfa-exemption-records").fields = ["name"]), /fields belongs to a tables matcher/],
    [
      (l) => (matcherOf(l, "control-mfa-exemption-records").tables = ["sys_user_grmember"]),
      /must have exactly one of tables, properties, unresolvedTable, calls, preferences, classWords and records/,
    ],
    [(l) => (matcherOf(l, "control-ip-restriction").recordTables = ["sys_user_grmember"]), /recordTables belongs to a records matcher/],
    // FIX-274: `fieldsContaining`, a table matcher's parts of a field's name: a non-empty list of
    // lower-case parts, none empty or holding another, and of a `tables` matcher only.
    [(l) => (matcherOf(l, "control-mfa-user-field").fieldsContaining = []), /\.fieldsContaining must be a non-empty array/],
    [(l) => (matcherOf(l, "control-mfa-user-field").fieldsContaining = "mfa"), /\.fieldsContaining must be a non-empty array/],
    [(l) => (matcherOf(l, "control-mfa-user-field").fieldsContaining = ["mfa", 7]), /\.fieldsContaining\[1\] is not a string/],
    [(l) => (matcherOf(l, "control-mfa-user-field").fieldsContaining = ["mfa", null]), /\.fieldsContaining\[1\] is not a string/],
    [(l) => (matcherOf(l, "control-mfa-user-field").fieldsContaining = ["MFA"]), /\.fieldsContaining\[0\] "MFA" is not lower case/],
    [(l) => (matcherOf(l, "control-mfa-user-field").fieldsContaining = [""]), /\.fieldsContaining\[0\] "" is not a part of a field name/],
    [(l) => (matcherOf(l, "control-mfa-user-field").fieldsContaining = ["mfa*"]), /\.fieldsContaining\[0\] "mfa\*" is not a part of a field name/],
    [(l) => (matcherOf(l, "control-mfa-user-field").fieldsContaining = ["multi factor"]), /"multi factor" is not a part of a field name/],
    [(l) => (matcherOf(l, "control-mfa-user-field").fieldsContaining = ["mfa", "mfa"]), /\.fieldsContaining\[1\] "mfa" is a duplicate/],
    [(l) => (matcherOf(l, "control-mfa-user-field").fieldsContaining = ["mfa", "u_mfa"]), /\.fieldsContaining\[1\] "u_mfa" holds the matcher's part mfa/],
    [(l) => (matcherOf(l, "control-mfa").fieldsContaining = ["mfa"]), /\.fieldsContaining belongs to a tables matcher/],
    [(l) => (matcherOf(l, "control-mfa-exemption-records").fieldsContaining = ["mfa"]), /\.fieldsContaining belongs to a tables matcher/],
    [(l) => (l.rows[7].match[0].fieldsContaining = ["mfa"]), /rows\[7\]\.match\[0\]\.fieldsContaining belongs to a tables matcher/],
    [
      (l) => delete matcherOf(l, "control-mfa-user-field").tables,
      /must have exactly one of tables, properties, unresolvedTable, calls, preferences, classWords and records/,
    ],
    [(l) => delete matcherOf(l, "control-mfa-user-field").fieldsContaining, /fieldNamedAtRunTime needs fields or fieldsContaining/],
  ];
  for (const [edit, problem] of cases) assert.match(problems(edit), problem, String(edit));
  // FIX-274: a list with a malformed part is refused whole; a matcher may have exact fields beside its parts.
  const broken = structuredClone(good);
  matcherOf(broken, "control-mfa-user-field").fieldsContaining = [""];
  assert.throws(() => validateNeverList(broken), /fieldsContaining\[0\] "" is not a part of a field name/);
  assert.equal(
    problems((l) => (matcherOf(l, "control-mfa-user-field").fields = ["u_kgfix_flag"])),
    "",
  );
  assert.deepEqual(neverListProblems(null), ["the never list is not a JSON object"]);
  assert.deepEqual(neverListProblems([]), ["the never list is not a JSON object"]);
  assert.throws(() => validateNeverList({ ...good, version: 0 }), /^Error: the never list is not valid: version must be a positive integer$/);
  assert.equal(validateNeverList(good).version, 8);
});

test("FIX-154: dropTableAndExtensions() drops the tables that extend its own, the knowledge's; without the knowledge, a platform table's counts as every listed table, the customer's own as itself", () => {
  // kb-mini, with the dictionary and the tables' table as extensions of an application file.
  const extracted = JSON.parse(read("test/analyzer/kb-mini/extracted.json"));
  extracted.datasets.tables = extracted.datasets.tables.map((row) =>
    row[1] === "sys_dictionary" || row[1] === "sys_db_object" ? [...row.slice(0, 3), "t_sys_metadata", ...row.slice(4)] : row,
  );
  extracted.datasets.tables.push(["t_sys_metadata", "sys_metadata", "Application File", "", "global", "1"]);
  const home = tempDir("ai4snow-never-drop-");
  const meta = writeKnowledge("drop", "example.service-now.com", plausible(extracted), 1, home);
  const knowledge = { schema: openSchema("drop", home), build: meta.buildId };
  closeBeforeCleanup(() => knowledge.schema.close());
  const never = (script, withKnowledge) =>
    judgeScript(script, {
      flags: flagsOf({ write: true, reason: "approved", allow: ["WRITE-SCHEMA"] }),
      context: { protected: false },
      all: true,
      ...(withKnowledge ? { knowledge } : {}),
    })
      .findings.filter((f) => f.never)
      .map((f) => `${f.rule}${f.table ? `:${f.table}` : ""}`);
  const every = [
    "WRITE-POLICY-PROPERTY",
    "NEVER-EVIDENCE",
    "NEVER-CONTROL",
    "NEVER-PLATFORM-APP",
    "NEVER-TABLE-ACCESS",
    "WRITE-UPDATESET-SWITCH",
    "WRITE-UPDATESET-LIFECYCLE",
  ];
  const metadata = "new TableUtils('sys_metadata').dropTableAndExtensions();\nreturn 1;";
  assert.deepEqual(never(metadata, true), ["NEVER-CONTROL:sys_dictionary", "NEVER-TABLE-ACCESS:sys_db_object"]);
  assert.deepEqual(never(metadata, false), every);
  // The knowledge shows that no listed table extends task: its drop keeps its tier X (WRITE-SCHEMA).
  const task = "new TableUtils('task').dropTableAndExtensions('task');\nreturn 1;";
  assert.deepEqual(never(task, true), []);
  assert.deepEqual(never(task, false), every);
  // A table the knowledge does not hold counts as without it; the customer's own table's extensions are the customer's.
  assert.deepEqual(never("new TableUtils('kgfix_unknown').dropTableAndExtensions();\nreturn 1;", true), every);
  for (const withKnowledge of [true, false])
    assert.deepEqual(never("new TableUtils('x_acme_wo_order').dropTableAndExtensions();\nreturn 1;", withKnowledge), []);
  // drop() and dropAndClean() drop their own table only.
  assert.deepEqual(never("new TableUtils('sys_metadata').drop();\nreturn 1;", false), []);
  assert.deepEqual(never("new TableUtils('sys_dictionary').dropAndClean();\nreturn 1;", false), ["NEVER-CONTROL:sys_dictionary"]);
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
  // FIX-154: each MFA table is in the MFA family too.
  for (const [name, id] of [
    [" Multi_Factor_Criteria ", "control-mfa-criteria"],
    ["USER_MULTIFACTOR_AUTH", "control-mfa-user-factors"],
    ["sys_user_multi_factor_setup", "control-mfa-user-factors"],
    ["sys_user_public_credential", "control-mfa-user-factors"],
  ]) {
    for (const op of ["insert", "update", "delete"]) {
      assert.deepEqual(
        neverTableHits(name, op).map((hit) => `${hit.row.rule} ${hit.matcher.id}`),
        [`NEVER-CONTROL ${id}`, "NEVER-CONTROL control-mfa-family"],
        `${name} ${op}`,
      );
    }
  }
  for (const name of ["x_acme_multi_factor_criteria", "u_multi_factor_criteria", "sys_user_public_cred", "sys_dictionar", "sys_dict_override"]) {
    assert.deepEqual(neverTableHits(name, "update"), [], name);
  }
  // FIX-154: the names just outside FIX-062's exact names are in a family now, and a family's documented tables of other data are not.
  for (const [name, id] of [
    ["multi_factor_criteria_x", "control-mfa-family"],
    ["sys_user_public_credentials", "control-mfa-family"],
    ["sys_dictionary_overrides", "control-audit-family"],
    ["sys_schema_attribute_m2m", "control-audit-family"],
    ["sys_auth_policy_context", "control-adaptive-auth-family"],
  ]) {
    assert.deepEqual(
      neverTableHits(name, "delete").map((hit) => hit.matcher.id),
      [id],
      name,
    );
  }
  for (const name of ["sys_schema_attribute", "sys_auth_profile_basic", " SYS_AUTH_SCOPE "]) assert.deepEqual(neverTableHits(name, "insert"), [], name);
  // Review round 1: every op of a dictionary override; FIX-154: the audit family's too.
  for (const op of ["insert", "update", "delete"]) {
    assert.deepEqual(
      neverTableHits(" SYS_Dictionary_Override ", op).map((hit) => hit.matcher.id),
      ["control-audit-dictionary-override", "control-audit-family"],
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

/** How a script spells a name. */
const FORMS = {
  literal: (name) => ({ prelude: "", expr: `'${name}'` }),
  "upper case": (name) => ({ prelude: "", expr: `'${name.toUpperCase()}'` }),
  joined: (name) => ({ prelude: "", expr: `'${name.slice(0, 4)}' + '${name.slice(4)}'` }),
  variable: (name) => ({ prelude: `var name = '${name}';\n`, expr: "name" }),
};

/** The scripts of a matcher: every form for its first name, the literal for the others, per op. */
function scriptsOf(matcher) {
  const scripts = [];
  if (matcher.calls) return callScripts(matcher);
  if (matcher.preferences) return preferenceScripts(matcher);
  if (matcher.classWords) return classScripts(matcher);
  if (matcher.records) return recordScripts(matcher);
  if (matcher.tables) {
    const set = fieldOf(matcher) ? `gr.${fieldOf(matcher)} = 'x';\n` : "";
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

/**
 * The forms of a named control record (FIX-154): its first name in every form, the other names
 * literally, in a write of each op of the matcher's first table, a literal write of each other
 * table, and a run of a scheduled job where the matcher names the jobs' tables.
 */
function recordScripts(matcher) {
  const scripts = [];
  const [first, ...others] = matcher.recordTables.map(nameOf);
  const body = (op) =>
    op === "insert" ? "gr.initialize();\ngr.insert();" : op === "update" ? "gr.query();\nif (gr.next()) gr.update();" : "gr.deleteMultiple();";
  matcher.records.forEach((record, i) => {
    for (const op of i === 0 ? matcher.ops : ["update"]) {
      for (const [form, spell] of Object.entries(FORMS)) {
        if (i > 0 && form !== "literal") continue;
        const { prelude, expr } = spell(record);
        scripts.push(`${prelude}var gr = new GlideRecord('${first}');\ngr.addQuery('name', ${expr});\n${body(op)}\nreturn 1;`);
      }
    }
  });
  for (const table of others)
    scripts.push(`var gr = new GlideRecord('${table}');\ngr.addQuery('name', '${matcher.records[0]}');\n${body("insert")}\nreturn 1;`);
  if (matcher.recordTables.some((pattern) => pattern.startsWith("sysauto")))
    scripts.push(`var j = new GlideRecord('sysauto_script');\nif (j.get('name', '${matcher.records[0]}')) gs.executeNow(j);\nreturn 1;`);
  return scripts;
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
  // FIX-062: the control tables are exact names; FIX-154: their families take the names around them, but a family's documented tables of other data.
  assert.deepEqual(named("new GlideRecord('Multi_Factor_Criteria') // SYS_DICTIONARY"), [
    "control-audit-dictionary:sys_dictionary",
    "control-mfa-criteria:multi_factor_criteria",
    "control-mfa-family:multi_factor*",
  ]);
  assert.deepEqual(named("x_acme_multi_factor_criteria sys_dictionar sys_user_public_cred user_multi"), []);
  assert.deepEqual(named("sys_dictionary_overrides user_multifactor_authx sys_user_public_credentials"), [
    "control-audit-family:sys_dictionary*",
    "control-mfa-family:user_multifactor*",
  ]);
  assert.deepEqual(named("'sys_dictionary_override'"), ["control-audit-dictionary-override:sys_dictionary_override", "control-audit-family:sys_dictionary*"]);
  assert.deepEqual(named("sys_schema_attribute sys_auth_profile_basic sys_auth_scope"), []);
});

test("next names the never rules and the list's version, keeps B-287's words for ai4snow.policy, and wins over every other instruction", () => {
  const evidence = judge("var gr = new GlideRecord('sys_audit');\ngr.addQuery('tablename', 'x');\ngr.deleteMultiple();\nlet n = 1;\nreturn n;");
  assert.equal(
    evidence.next,
    "Remove the writes NEVER-EVIDENCE found; if such a change is needed, a person makes it in the instance. NEVER-EVIDENCE is on ai-4-snow's never list (version 8). No flag unlocks this. Tell the user.",
  );
  assert.ok(
    evidence.findings.some((f) => f.rule === "ES-LEVEL" && f.action === "block"),
    "a fixable finding too: the never list still speaks first",
  );
  const both = judge("gs.setProperty('ai4snow.policy', 'x');\ngs.setProperty('glide.rollback.x', 'y');", {}, { protected: true });
  assert.equal(
    both.next,
    "Remove the write to ai4snow.policy: that property is reserved, and only the instance owner sets it, in the instance. Remove the writes NEVER-CONTROL found too; if such a change is needed, a person makes it in the instance. NEVER-CONTROL, WRITE-POLICY-PROPERTY are on ai-4-snow's never list (version 8). No flag unlocks this. Tell the user.",
  );
  assert.deepEqual(
    [both.decision, both.writeRefused, both.refused],
    ["block", undefined, ["WRITE-PROPERTY"]],
    "the other X rule is still refused on the protected instance",
  );
});

// ---------------------------------------------------------------------------------------
// FIX-274: the Users table's MFA field, failing closed by a part of its name until FIX-187's run names it

const mfaUserField = () => NEVER_LIST.rows.flatMap((row) => row.match).find((matcher) => matcher.id === "control-mfa-user-field");

test("FIX-274: NEVER-CONTROL's MFA family takes an insert or update of sys_user that sets a field whose name holds mfa or multifactor, in any case, or one named at run time; not a delete", () => {
  const row = NEVER_LIST.rows.find((r) => r.match.includes(mfaUserField()));
  const matcher = mfaUserField();
  assert.equal(row.id, "NEVER-CONTROL");
  assert.deepEqual(
    [matcher.tables, matcher.ops, matcher.fieldsContaining, matcher.fieldNamedAtRunTime, matcher.fields, matcher.verified],
    [["sys_user"], ["insert", "update"], ["mfa", "multifactor"], true, undefined, false],
  );
  // In the MFA family: after each user's second factors, before the families of the tables.
  const ids = row.match.map((m) => m.id);
  assert.equal(ids.indexOf("control-mfa-user-field"), ids.indexOf("control-mfa-user-factors") + 1);
  for (const op of ["insert", "update"]) {
    assert.deepEqual(
      neverTableHits(" SYS_User ", op).map((hit) => `${hit.row.rule} ${hit.matcher.id} ${hit.pattern}`),
      ["NEVER-CONTROL control-mfa-user-field sys_user"],
      op,
    );
  }
  assert.deepEqual(neverTableHits("sys_user", "delete"), []);
  for (const name of ["sys_users", "sys_use", "x_acme_sys_user", "u_sys_user", "sys_user_group"]) assert.deepEqual(neverTableHits(name, "update"), [], name);
  assert.ok(isNeverFieldTable(" SYS_USER ") && !isNeverFieldTable("sys_user_group") && !isNeverFieldTable("incident"));
  // The names a place reads, normalized (trimmed, lower case): the part anywhere in the name.
  const taken = (names) => neverFieldsTaken(matcher, new Set(names));
  assert.deepEqual(taken(["email", "u_mfa_enabled", "mfa_x", "name", "u_multifactor_y", "enable_multifactor_authn", "active", "locked_out"]), [
    "u_mfa_enabled",
    "mfa_x",
    "u_multifactor_y",
    "enable_multifactor_authn",
  ]);
  // The lead's two parts: another spelling is FIX-187's run's to find.
  assert.deepEqual(taken(["u_multi_factor", "m_f_a", "email"]), []);
  // FIX-062's exact names are read as before, in the matcher's order.
  const dictionary = NEVER_LIST.rows.flatMap((r) => r.match).find((m) => m.id === "control-audit-dictionary");
  assert.deepEqual(neverFieldsTaken(dictionary, new Set(["attributes", "audit_x", "audit"])), ["audit", "attributes"]);
});

/** FIX-274's forms: each sets a field the matcher takes, or one named at run time, by an insert or an update. */
const MFA_FIELD_WRITES = Object.entries({
  "u_mfa_enabled assigned": "u.u_mfa_enabled = false;",
  "MFA_x by setValue": "u.setValue('MFA_x', 'false');",
  "u_multifactor_y by its element": "u.u_multifactor_y.setValue(false);",
  "a field named at run time": "u.setValue(A4S.params.kgfixField, 'x');",
}).flatMap(([what, set]) => [
  [`${what}, insert`, `var u = new GlideRecord('sys_user');\nu.initialize();\nu.user_name = 'kgfix';\n${set}\nu.insert();\nreturn 1;`],
  [`${what}, update`, `var u = new GlideRecord('sys_user');\nif (u.get('kgfix1')) {\n  ${set}\n  u.update();\n}\nreturn 1;`],
]);

test("FIX-274: a sys_user insert or update that sets u_mfa_enabled, MFA_x, u_multifactor_y or a field named at run time is refused as NEVER-CONTROL whatever the flags, on both paths, protected and unprotected, and inside a story frame", () => {
  for (const [what, script] of MFA_FIELD_WRITES) {
    for (const path of ["", RHINO]) {
      const plain = judge(path + script);
      const allow = [...new Set(plain.findings.filter((f) => f.action === "block" && !f.never).map((f) => f.rule))];
      for (const flags of [{}, { write: true, reason: "approved", allow }, { write: true, reason: "approved", allow, force: true, allowHeavy: true }]) {
        for (const context of [{ protected: false }, { protected: true }, { protected: false, frame: FRAME }, { protected: true, frame: FRAME }]) {
          const at = `${what}${path ? " (scan)" : ""}: ${JSON.stringify(flags)} ${JSON.stringify(context)}`;
          const verdict = judge(path + script, { ...flags, ...(context.protected ? { allowProtected: true, reason: "approved" } : {}) }, context);
          assert.equal(verdict.decision, "block", at);
          const finding = verdict.findings.find((f) => f.rule === "NEVER-CONTROL");
          assert.deepEqual([finding?.action, finding?.resolve, finding?.unlock, finding?.never], ["block", "none", undefined, true], at);
          assert.ok(verdict.next.includes("No flag unlocks this") && !verdict.next.includes("--"), `${at}: ${verdict.next}`);
        }
      }
    }
  }
  // The walk names the field it saw set, or says it cannot name one.
  const [, update] = MFA_FIELD_WRITES.find(([what]) => what === "u_mfa_enabled assigned, update");
  assert.match(
    judge(update).findings.find((f) => f.rule === "NEVER-CONTROL").message,
    /^GlideRecord\.update\(\) updates records of sys_user in a script that sets u_mfa_enabled, one of the instance's own controls: /,
  );
  const [, unnamed] = MFA_FIELD_WRITES.find(([what]) => what === "a field named at run time, insert");
  assert.match(judge(unnamed).findings.find((f) => f.rule === "NEVER-CONTROL").message, /sys_user in a script that sets a field the analyzer cannot name, /);
});

test("FIX-274: a sys_user write of name, email, active or locked_out, a delete and a read keep their verdicts in the walk; the text scan, which cannot tell the fields, refuses the insert or update", () => {
  const allow = ["WRITE-SECURITY-TABLE", "WRITE-BULK"];
  const summary = (script, flags = {}, context = { protected: false }) => {
    const verdict = judge(script, flags, context);
    return [
      verdict.decision,
      [...new Set(verdict.findings.filter((f) => f.action === "block").map((f) => f.rule))].sort(),
      verdict.findings.some((f) => f.never),
    ];
  };
  for (const [op, tier, script] of [
    [
      "update",
      "WRITE-DML",
      "var u = new GlideRecord('sys_user');\nif (u.get('kgfix1')) {\n  u.name = 'Kgfix';\n  u.setValue('email', 'kgfix@example.com');\n  u.active = false;\n  u.locked_out = true;\n  u.update();\n}\nreturn 1;",
    ],
    [
      "insert",
      "WRITE-DML",
      "var u = new GlideRecord('sys_user');\nu.initialize();\nu.user_name = 'kgfix';\nu.name = 'Kgfix';\nu.email = 'kgfix@example.com';\nu.active = true;\nu.locked_out = false;\nreturn u.insert();",
    ],
    ["update", "WRITE-BULK", "new GlideQuery('sys_user').where('active', false).updateMultiple({ locked_out: true });\nreturn 1;"],
    ["delete", "WRITE-BULK", "var u = new GlideRecord('sys_user');\nu.addQuery('u_mfa_enabled', false);\nu.deleteMultiple();\nreturn 1;"],
    ["delete", "WRITE-DML", "var u = new GlideRecord('sys_user');\nif (u.get('kgfix1')) {\n  u.u_mfa_enabled = false;\n  u.deleteRecord();\n}\nreturn 1;"],
  ]) {
    // Their verdicts before FIX-274: WRITE-SECURITY-TABLE's tier X, which --write with its --allow sends, and a protected profile refuses.
    assert.deepEqual(summary(script), ["block", [tier, "WRITE-SECURITY-TABLE"], false], script);
    assert.deepEqual(summary(script, { write: true, reason: "approved", allow }), ["warn", [], false], script);
    assert.deepEqual(
      summary(script, { write: true, reason: "approved", allow, allowProtected: true }, { protected: true }),
      ["protected", [tier, "WRITE-SECURITY-TABLE"], false],
      script,
    );
    assert.deepEqual(summary(script, {}, { protected: false, frame: FRAME }), ["block", ["FRAME-READ-STRICT", tier, "WRITE-SECURITY-TABLE"], false], script);
    // The scan fails closed on an insert or update of the table (as on FIX-062's narrowed rows); a delete keeps its verdict.
    const scanned = summary(RHINO + script, { write: true, reason: "approved", allow, force: true });
    assert.deepEqual(scanned, op === "delete" ? ["warn", [], false] : ["block", ["NEVER-CONTROL"], true], script);
  }
  for (const script of [
    "var u = new GlideRecord('sys_user');\nu.addQuery('u_mfa_enabled', true);\nu.setLimit(5);\nu.query();\nreturn u.hasNext() ? u.getValue('u_mfa_enabled') : null;",
    "return new GlideQuery('sys_user').where('u_mfa_enabled', true).select('user_name', 'u_mfa_enabled').toArray(5);",
    "var ga = new GlideAggregate('sys_user');\nga.addQuery('u_mfa_enabled', false);\nga.addAggregate('COUNT');\nga.query();\nreturn ga.next() ? ga.getAggregate('COUNT') : 0;",
  ]) {
    assert.deepEqual(summary(script), ["pass", [], false], script);
    assert.deepEqual(summary(RHINO + script, { write: true, reason: "approved", force: true }), ["warn", [], false], script);
  }
});

test("FIX-274: another table's field named mfa or multifactor is not this row's, on both paths", () => {
  for (const table of ["incident", "sys_user_group", "sys_users", "x_acme_user", "u_user_profile"]) {
    const script = `var r = new GlideRecord('${table}');\nif (r.get('kgfix1')) {\n  r.u_mfa_enabled = false;\n  r.setValue('u_multifactor_y', 'x');\n  r.update();\n}\nreturn 1;`;
    for (const path of ["", RHINO]) {
      const verdict = judge(path + script, { write: true, reason: "approved", allow: ["WRITE-SECURITY-TABLE"], force: true });
      assert.deepEqual(
        verdict.findings.filter((f) => f.never).map((f) => f.rule),
        [],
        `${table}${path ? " (scan)" : ""}`,
      );
    }
  }
});

test("FIX-274: a growing table name that may spell sys_user keeps its verdict in the walk, where no field the row takes is set; the scan, which cannot tell, refuses the script's write", () => {
  const close = "function close(r) {\n  r.setValue('state', 7);\n  r.update();\n}\nvar inc = new GlideRecord('incident');\nif (inc.get('abc')) close(inc);\n";
  for (const line of [
    "var t = 'sys_user';\nif (inc.active) t += '_group';\nvar n = new GlideRecord(t);",
    "var t = 'sys_';\nt += 'user';\nvar n = new GlideRecord(t);",
  ]) {
    const script = `${close}${line}\nreturn 1;`;
    assert.notEqual(judge(script, { write: true, reason: "approved" }).decision, "block", line);
    const neverRules = (verdict) => [...new Set(verdict.findings.filter((f) => f.never).map((f) => f.rule))];
    assert.deepEqual(neverRules(judge(`${close}${line}\nn.setValue('u_mfa_enabled', false);\nn.update();\nreturn 1;`, { write: true, reason: "approved" })), [
      "NEVER-CONTROL",
    ]);
    assert.deepEqual(neverRules(judge(`${RHINO}${script}`, { write: true, reason: "approved" })), ["NEVER-CONTROL"], line);
  }
});
