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
import { everyAllow, judgeApproved } from "./support/approve.mjs";
import { closeBeforeCleanup, tempDir } from "./support/tmp.mjs";
import {
  NEVER_LIST,
  NEVER_RULES,
  isNeverFieldTable,
  neverExtensionPartInScript,
  neverFieldsTaken,
  neverHierarchy,
  neverHierarchyUnknownHits,
  neverListProblems,
  neverNamesIn,
  neverPropertyHit,
  neverPropertyMentions,
  neverRows,
  neverRules,
  neverTableHits,
  validateNeverList,
} from "../build/never/index.js";
import { BEFORE_CASES, BODY, FRAME, PLACES, RHINO, VAULT, applies, contextOf, fieldOf, flagsOf, judge, nameOf } from "./never-list-places.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(path.join(root, file), "utf8");

// B-259 at B-034's seam: before() reads no matcher without tables, properties or records (the
// records matchers for the run's sys_ids since FIX-273). The copy carries each, and a run whose
// targets name what they cover, beside every neighbour of the place, runs.
test("before() leaves every matcher without tables, properties or records alone: the copy carries it, and the run runs", () => {
  const everywhere = NEVER_LIST.rows.filter((row) => row.scope === "everywhere");
  const alone = everywhere.flatMap((row) => row.match.filter((matcher) => !PLACES.before.applies(matcher)).map((matcher) => ({ row, matcher })));
  assert.deepEqual(
    alone.map(({ matcher }) => matcher.id),
    [
      "switch-update-set",
      "switch-application",
      "switch-preferences",
      "update-set-api",
      "update-set-classes",
      "impersonate-calls",
      "decrypt-calls",
      "decrypt-key-management",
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
    // A target names its table, not its records: the tables of the named control records run where the run holds no sys_id (FIX-154, FIX-273).
    tables: [
      ...neighbours.flatMap((t) => t.tables),
      { table: "sys_user_preference", ops: ["insert", "update", "delete"] },
      // An insert or update of a membership is a grant (B-946); a delete is not.
      { table: "sys_user_grmember", ops: ["delete"] },
      { table: "sysauto_script", ops: ["update"] },
    ],
    properties: [...neighbours.flatMap((t) => t.properties), "sys_update_set", "apps.current_app", "updateSetForScope.x_kg_app"],
  });
});

// ---------------------------------------------------------------------------------------
// The data file

test("the shipped list is valid, at version 10, frozen, and its rows are the thirteen the story spec names: eleven everywhere, two inside a frame", () => {
  assert.deepEqual(neverListProblems(JSON.parse(read("src/never/never-v1.json"))), []);
  assert.equal(NEVER_LIST.version, 10);
  const ids = [
    "WRITE-POLICY-PROPERTY",
    "NEVER-EVIDENCE",
    "NEVER-CONTROL",
    "NEVER-PLATFORM-APP",
    "NEVER-TABLE-ACCESS",
    "WRITE-UPDATESET-SWITCH",
    "WRITE-UPDATESET-LIFECYCLE",
    "NEVER-GRANT",
    "NEVER-IMPERSONATE",
    "NEVER-DECRYPT",
    "NEVER-CREDENTIAL",
  ];
  assert.deepEqual(
    NEVER_LIST.rows.map((row) => `${row.scope} ${row.id}`),
    [...ids.map((id) => `everywhere ${id}`), "frame WRITE-UNRESOLVED-TABLE", "frame NEVER-TABLEUTILS-DROP"],
  );
  assert.ok(NEVER_LIST.rows.every((row) => row.rule === row.id));
  // Outside a frame no flag unlocks the eleven; inside one, the frame's rows too (B-036, B-035).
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
      const names =
        matcher.tables ??
        matcher.properties ??
        matcher.calls ??
        matcher.preferences ??
        matcher.classWords ??
        matcher.records ??
        matcher.fieldTypes ??
        matcher.namespaces ??
        matcher.ops;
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
      /rows\[2\]\.match\[0\] must have exactly one of tables, properties, unresolvedTable, calls, preferences, classWords, records, fieldTypes and namespaces/,
    ],
    [
      (l) => delete l.rows[3].match[0].tables,
      /rows\[3\]\.match\[0\] must have exactly one of tables, properties, unresolvedTable, calls, preferences, classWords, records, fieldTypes and namespaces/,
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
      /rows\[6\]\.match\[3\] must have exactly one of tables, properties, unresolvedTable, calls, preferences, classWords, records, fieldTypes and namespaces/,
    ],
    [(l) => (l.rows[0].match[0].ops = ["insert"]), /rows\[0\]\.match\[0\]\.ops belongs to a tables matcher/],
    // The third kind (B-036): `unresolvedTable`, true, with ops, and nothing of the other two.
    [(l) => (l.rows[11].match[0].unresolvedTable = false), /rows\[11\]\.match\[0\]\.unresolvedTable must be true/],
    [
      (l) => (l.rows[11].match[0].tables = ["x_acme"]),
      /rows\[11\]\.match\[0\] must have exactly one of tables, properties, unresolvedTable, calls, preferences, classWords, records, fieldTypes and namespaces/,
    ],
    [(l) => delete l.rows[11].match[0].ops, /rows\[11\]\.match\[0\]\.ops must be a non-empty array/],
    [(l) => (l.rows[11].match[0].fields = ["access"]), /rows\[11\]\.match\[0\]\.fields belongs to a tables matcher/],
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
      /must have exactly one of tables, properties, unresolvedTable, calls, preferences, classWords, records, fieldTypes and namespaces/,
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
    [(l) => (l.rows[11].match[0].fieldsContaining = ["mfa"]), /rows\[11\]\.match\[0\]\.fieldsContaining belongs to a tables matcher/],
    [
      (l) => delete matcherOf(l, "control-mfa-user-field").tables,
      /must have exactly one of tables, properties, unresolvedTable, calls, preferences, classWords, records, fieldTypes and namespaces/,
    ],
    [(l) => delete matcherOf(l, "control-mfa-user-field").fieldsContaining, /fieldNamedAtRunTime needs fields or fieldsContaining/],
    // FIX-287: `extensions`, the tables that extend a matcher's own: true or false, on a tables
    // matcher of whole names with parts of a field's name, which a table whose hierarchy a place
    // does not know is judged by, and without `except`.
    [(l) => (matcherOf(l, "control-mfa-user-field").extensions = "true"), /\.extensions must be true or false/],
    [(l) => (matcherOf(l, "control-mfa-user-field").extensions = 1), /\.extensions must be true or false/],
    [(l) => delete matcherOf(l, "control-mfa-user-field").fieldsContaining, /\.extensions needs fieldsContaining/],
    [(l) => (matcherOf(l, "control-mfa-user-field").tables = ["sys_user*"]), /\.extensions needs whole table names, not a prefix/],
    [(l) => (matcherOf(l, "control-mfa-user-field").except = ["sys_user"]), /\.extensions cannot be combined with except/],
    [(l) => (matcherOf(l, "control-mfa").extensions = true), /\.extensions belongs to a tables matcher/],
    [(l) => (matcherOf(l, "control-mfa-exemption-records").extensions = true), /\.extensions belongs to a tables matcher/],
    // B-946: `fieldTypes` with ops, `namespaces` with operationWords, and a table matcher's `knownExtensions`.
    [(l) => (matcherOf(l, "credential-field-types").fieldTypes = []), /\.fieldTypes must be a non-empty array/],
    [(l) => (matcherOf(l, "credential-field-types").fieldTypes = ["Password"]), /\.fieldTypes\[0\] "Password" is not a lower-case dictionary type/],
    [(l) => delete matcherOf(l, "credential-field-types").ops, /\.ops must be a non-empty array/],
    [(l) => (matcherOf(l, "credential-field-types").fields = ["u_pin"]), /\.fields belongs to a tables matcher/],
    [(l) => (matcherOf(l, "credential-field-types").tables = ["sys_user"]), /must have exactly one of tables, /],
    [(l) => (matcherOf(l, "decrypt-key-management").namespaces = []), /\.namespaces must be a non-empty array/],
    [(l) => (matcherOf(l, "decrypt-key-management").namespaces = ["SN_KMF_NS"]), /\.namespaces\[0\] "SN_KMF_NS" is not a lower-case namespace/],
    [(l) => delete matcherOf(l, "decrypt-key-management").operationWords, /\.operationWords must be a non-empty array/],
    [(l) => (matcherOf(l, "decrypt-key-management").operationWords = ["De crypt"]), /\.operationWords\[0\] "De crypt" is not a lower-case word/],
    [(l) => (matcherOf(l, "decrypt-key-management").ops = ["insert"]), /\.ops belongs to a tables matcher/],
    [(l) => (matcherOf(l, "decrypt-calls").operationWords = ["decrypt"]), /\.operationWords belongs to a namespaces matcher/],
    [(l) => (matcherOf(l, "credential-discovery").knownExtensions = "true"), /\.knownExtensions must be true or false/],
    [(l) => (matcherOf(l, "credential-discovery").tables = ["discovery_cred*"]), /\.knownExtensions needs whole table names, not a prefix/],
    [(l) => (matcherOf(l, "credential-discovery").except = ["discovery_credentials"]), /\.knownExtensions cannot be combined with except/],
    [(l) => (matcherOf(l, "control-mfa-user-field").knownExtensions = true), /\.knownExtensions cannot be combined with extensions/],
    [(l) => (matcherOf(l, "control-mfa").knownExtensions = true), /\.knownExtensions belongs to a tables matcher/],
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
  // FIX-287: a matcher may leave `extensions` out or set it false; the shipped list sets it on the MFA row's field only.
  assert.equal(
    problems((l) => (matcherOf(l, "control-mfa-user-field").extensions = false)),
    "",
  );
  assert.equal(
    problems((l) => (matcherOf(l, "control-audit-dictionary").extensions = false)),
    "",
  );
  assert.deepEqual(
    NEVER_LIST.rows.flatMap((row) => row.match.filter((m) => "extensions" in m).map((m) => `${m.id}:${m.extensions}`)),
    ["control-mfa-user-field:true"],
  );
  assert.deepEqual(neverListProblems(null), ["the never list is not a JSON object"]);
  assert.deepEqual(neverListProblems([]), ["the never list is not a JSON object"]);
  assert.throws(() => validateNeverList({ ...good, version: 0 }), /^Error: the never list is not valid: version must be a positive integer$/);
  assert.equal(validateNeverList(good).version, 10);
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
    judgeApproved(
      (flags) => judgeScript(script, { flags: flagsOf(flags), context: { protected: false }, all: true, ...(withKnowledge ? { knowledge } : {}) }),
      { write: true, reason: "approved", allow: ["WRITE-SCHEMA"] },
    )
      .findings.filter((f) => f.never)
      .map((f) => `${f.rule}${f.table ? `:${f.table}` : ""}`);
  // B-946: the rows with tables only; NEVER-IMPERSONATE and NEVER-DECRYPT name none.
  const every = [
    "WRITE-POLICY-PROPERTY",
    "NEVER-EVIDENCE",
    "NEVER-CONTROL",
    "NEVER-PLATFORM-APP",
    "NEVER-TABLE-ACCESS",
    "WRITE-UPDATESET-SWITCH",
    "WRITE-UPDATESET-LIFECYCLE",
    "NEVER-GRANT",
    "NEVER-CREDENTIAL",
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
  for (const name of ["sys_schema_attribute", " SYS_AUTH_SCOPE "]) assert.deepEqual(neverTableHits(name, "insert"), [], name);
  // B-946: an authentication profile's insert is a credential's; its delete keeps its tier X.
  assert.deepEqual(
    neverTableHits("sys_auth_profile_basic", "insert").map((hit) => `${hit.row.rule} ${hit.matcher.id}`),
    ["NEVER-CREDENTIAL credential-records"],
  );
  assert.deepEqual(neverTableHits("sys_auth_profile_basic", "delete"), []);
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
  if (matcher.namespaces) return operationScripts(matcher);
  if (matcher.fieldTypes) return typedScripts(matcher);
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
  // FIX-273: a record of the first table chosen by a key the script reads at run time, and by a part of the first name.
  scripts.push(`var gr = new GlideRecord('${first}');\ngr.get(gs.getProperty('x_kg.key'));\ngr.update();\nreturn 1;`);
  scripts.push(`var gr = new GlideRecord('${first}');\ngr.addQuery('name', 'STARTSWITH', '${matcher.records[0].slice(0, 3)}');\n${body("update")}\nreturn 1;`);
  if (matcher.recordTables.some((pattern) => pattern.startsWith("sysauto")))
    scripts.push("var j = new GlideRecord('sysauto_script');\nif (j.get(gs.getProperty('x_kg.job'))) gs.executeNow(j);\nreturn 1;");
  return scripts;
}

/** The forms of a namespace's operation (B-946): each word in an operation's name, its spellings, an alias of the class, `global.`, and an operation known only at run time. */
function operationScripts(matcher) {
  const [ns] = matcher.namespaces;
  const run = (made) => `var o = ${made};\nreturn o.doOperation('abc');`;
  const scripts = [];
  matcher.operationWords.forEach((word, i) => {
    for (const [form, spell] of Object.entries(FORMS)) {
      if (i > 0 && form !== "literal") continue;
      const { prelude, expr } = spell(`kgfix_${word}ion`);
      scripts.push(prelude + run(`new ${ns}.KMFCryptoOperation('x_acme.kgfix', ${expr})`));
    }
  });
  const named = `'KGFIX_${matcher.operationWords[0].toUpperCase()}ION'`;
  scripts.push(`var K = ${ns}.KMFCryptoOperation;\n${run(`new K('x_acme.kgfix', ${named})`)}`);
  scripts.push(run(`new global.${ns}.KMFCryptoOperation('x_acme.kgfix', ${named})`));
  scripts.push(run(`new ${ns}.KMFCryptoOperation('x_acme.kgfix', kgfixOperation)`));
  return scripts;
}

/** The forms of a field of a password type (B-946): each spelling of the field, on the table whose field types the run's knowledge gives. */
function typedScripts(matcher) {
  return matcher.ops.flatMap((op) =>
    Object.values(FORMS).map((spell) => {
      const { prelude, expr } = spell("u_token");
      return `${prelude}var gr = new global.GlideRecord('${VAULT}');\ngr.setValue(${expr}, 'x');\n${BODY[op]}\nreturn 1;`;
    }),
  );
}

/** Every subset of the consent a user or an agent can give. */
const CONSENTS = ["write", "allow", "force", "comment"];

const subsets = (items) => items.reduce((all, item) => [...all, ...all.map((subset) => [...subset, item])], [[]]);

// Every row in the context it applies in; a frame row's calls too, which the analyzer applies in a frame (B-947, B-035).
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
        // Each approval by its rule and table (B-260); in a frame only those.
        const allow = everyAllow(plain.findings, { inFrame: contextOf(row).frame !== undefined });
        for (const consent of [...subsets(CONSENTS), ["allowHeavy"], [...CONSENTS, "allowHeavy"]]) {
          const comment = consent.includes("comment")
            ? `// ai4snow-disable-file ${row.rule} -- approved\n// ai4snow-disable-file ${others.join(", ") || row.rule} -- approved\n`
            : "";
          const script = `${comment}${base}`;
          const flags = {
            ...(consent.includes("write") ? { write: true, reason: "approved" } : {}),
            ...(consent.includes("allow") ? { allow } : {}),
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
  assert.deepEqual(named("sys_schema_attribute sys_auth_scope"), []);
  // B-946: the grants', credentials' and OAuth's tables, whole words too.
  assert.deepEqual(named("sys_user_has_role sys_auth_profile_basic discovery_credentials oauth_entity_scope"), [
    "grant-records:sys_user_has_role",
    "credential-records:sys_auth_profile*",
    "credential-oauth-secrets:oauth_*",
    "credential-discovery:discovery_credentials",
  ]);
  assert.deepEqual(named("x_acme_sys_user_has_role sys_user_has_roles discovery_credential oauth sys_certificates"), []);
});

test("next names the never rules and the list's version, keeps B-287's words for ai4snow.policy, and wins over every other instruction", () => {
  const evidence = judge("var gr = new GlideRecord('sys_audit');\ngr.addQuery('tablename', 'x');\ngr.deleteMultiple();\nlet n = 1;\nreturn n;");
  assert.equal(
    evidence.next,
    "Remove the writes NEVER-EVIDENCE found; if such a change is needed, a person makes it in the instance. NEVER-EVIDENCE is on ai-4-snow's never list (version 10). No flag unlocks this. Tell the user.",
  );
  assert.ok(
    evidence.findings.some((f) => f.rule === "ES-LEVEL" && f.action === "block"),
    "a fixable finding too: the never list still speaks first",
  );
  const both = judge("gs.setProperty('ai4snow.policy', 'x');\ngs.setProperty('glide.rollback.x', 'y');", {}, { protected: true });
  assert.equal(
    both.next,
    "Remove the write to ai4snow.policy: that property is reserved, and only the instance owner sets it, in the instance. Remove the writes NEVER-CONTROL found too; if such a change is needed, a person makes it in the instance. NEVER-CONTROL, WRITE-POLICY-PROPERTY are on ai-4-snow's never list (version 10). No flag unlocks this. Tell the user.",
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
  // FIX-287 adds the platform's spelling multi_factor and the tables that extend sys_user.
  assert.deepEqual(
    [matcher.tables, matcher.ops, matcher.fieldsContaining, matcher.fieldNamedAtRunTime, matcher.fields, matcher.extensions, matcher.verified],
    [["sys_user"], ["insert", "update"], ["mfa", "multifactor", "multi_factor"], true, undefined, true, false],
  );
  // In the MFA family: after each user's second factors, before the families of the tables.
  const ids = row.match.map((m) => m.id);
  assert.equal(ids.indexOf("control-mfa-user-field"), ids.indexOf("control-mfa-user-factors") + 1);
  for (const op of ["insert", "update"]) {
    assert.deepEqual(
      neverTableHits(" SYS_User ", op).map((hit) => `${hit.row.rule} ${hit.matcher.id} ${hit.pattern}`),
      // B-946: the grant's roles and the credential's password are fields of the table too.
      ["NEVER-CONTROL control-mfa-user-field sys_user", "NEVER-GRANT grant-roles-field sys_user", "NEVER-CREDENTIAL credential-user-password sys_user"],
      op,
    );
  }
  assert.deepEqual(neverTableHits("sys_user", "delete"), []);
  for (const name of ["sys_users", "sys_use", "x_acme_sys_user", "u_sys_user"]) assert.deepEqual(neverTableHits(name, "update"), [], name);
  // B-946: a group's roles are a grant's.
  assert.deepEqual(
    neverTableHits("sys_user_group", "update").map((hit) => hit.matcher.id),
    ["grant-roles-field"],
  );
  assert.ok(isNeverFieldTable(" SYS_USER ") && isNeverFieldTable("sys_user_group") && !isNeverFieldTable("incident"));
  // The names a place reads, normalized (trimmed, lower case): the part anywhere in the name.
  const taken = (names) => neverFieldsTaken(matcher, new Set(names));
  assert.deepEqual(taken(["email", "u_mfa_enabled", "mfa_x", "name", "u_multifactor_y", "enable_multifactor_authn", "active", "locked_out"]), [
    "u_mfa_enabled",
    "mfa_x",
    "u_multifactor_y",
    "enable_multifactor_authn",
  ]);
  // The lead's parts, FIX-287's multi_factor too: another spelling is FIX-187's run's to find.
  assert.deepEqual(taken(["u_multi_factor", "m_f_a", "multi-factor", "email"]), ["u_multi_factor"]);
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
      for (const context of [{ protected: false }, { protected: true }, { protected: false, frame: FRAME }, { protected: true, frame: FRAME }]) {
        const allow = everyAllow(plain.findings, { inFrame: context.frame !== undefined });
        for (const flags of [{}, { write: true, reason: "approved", allow }, { write: true, reason: "approved", allow, force: true, allowHeavy: true }]) {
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
  const allow = ["WRITE-SECURITY-TABLE:sys_user", "WRITE-BULK"];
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
    // The scan fails closed on an insert or update of the table (as on FIX-062's narrowed rows), for each row that names it (B-946); a delete keeps its verdict.
    const scanned = summary(RHINO + script, { write: true, reason: "approved", allow, force: true });
    assert.deepEqual(scanned, op === "delete" ? ["warn", [], false] : ["block", ["NEVER-CONTROL", "NEVER-CREDENTIAL", "NEVER-GRANT"], true], script);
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
    assert.deepEqual(neverRules(judge(`${RHINO}${script}`, { write: true, reason: "approved" })), ["NEVER-CONTROL", "NEVER-GRANT", "NEVER-CREDENTIAL"], line);
  }
});

// ---------------------------------------------------------------------------------------
// FIX-287: the MFA row's field on the tables that extend sys_user, and its spelling multi_factor

/** kb-mini, with the CSM contact table extending sys_user and a customer's table extending that (FIX-287). */
let hierarchy;
function hierarchyKnowledge() {
  if (hierarchy) return hierarchy;
  const extracted = JSON.parse(read("test/analyzer/kb-mini/extracted.json"));
  extracted.datasets.tables.push(["t_customer_contact", "customer_contact", "Contact", "t_sys_user", "global", "0"]);
  extracted.datasets.tables.push(["t_x_acme_vip_contact", "x_acme_vip_contact", "VIP Contact", "t_customer_contact", "global", "0"]);
  // The fields the neighbours set, so that the knowledge's own field check passes them.
  for (const field of ["name", "email", "active", "locked_out", "user_name", "u_mfa_enabled", "u_multi_factor"])
    extracted.datasets.fields.push(["sys_user", field, field, "string", "", "40", "0", "0", "1", "0", "global"]);
  const home = tempDir("ai4snow-never-hierarchy-");
  const meta = writeKnowledge("hierarchy", "example.service-now.com", plausible(extracted), 1, home);
  hierarchy = { schema: openSchema("hierarchy", home), build: meta.buildId };
  closeBeforeCleanup(() => hierarchy.schema.close());
  return hierarchy;
}

/** A verdict as the places judge it, with the run's knowledge and the --file texts where given. */
const judgeKnowing = (script, flags = {}, context = { protected: false }, knowledge = undefined, files = undefined) =>
  judgeScript(script, { flags: flagsOf(flags), context, includeInfo: true, all: true, ...(knowledge ? { knowledge } : {}), ...(files ? { files } : {}) });

/** The same, with every rule `flags.allow` names approved for all it reports in the script (B-260). */
const judgeKnowingApproved = (script, flags, ...rest) => judgeApproved((over) => judgeKnowing(script, over, ...rest), flags);

test("FIX-287: another table's field named mfa, multifactor or multi_factor is not the MFA row's where the run's knowledge holds the table outside sys_user's hierarchy, on both paths; without the knowledge it is", () => {
  for (const table of ["incident", "sys_user_group", "task", "u_vendor"]) {
    const script = `var r = new GlideRecord('${table}');\nif (r.get('kgfix1')) {\n  r.u_mfa_enabled = false;\n  r.setValue('u_multifactor_y', 'x');\n  r.U_Multi_Factor_Z = 'x';\n  r.update();\n}\nreturn 1;`;
    for (const path of ["", RHINO]) {
      // FIX-273 review round 5: the text scan pins no record of sys_user_group, which holds a control's named records: that row's, not this one's.
      const named = (f) => /may be one of the records the list names/.test(f.message);
      const never = (knowledge, own = false) =>
        judgeKnowingApproved(path + script, { write: true, reason: "approved", allow: ["WRITE-SECURITY-TABLE"], force: true }, { protected: false }, knowledge)
          .findings.filter((f) => f.never && !(own && named(f)))
          .map((f) => f.rule);
      // B-946: the scan, which cannot tell the fields, takes a group's insert or update for one that sets its roles.
      const roles = table === "sys_user_group" && path ? ["NEVER-GRANT"] : [];
      assert.deepEqual(never(hierarchyKnowledge(), true), roles, `${table}${path ? " (scan)" : ""}`);
      // Without the knowledge the table may extend sys_user (FIX-287).
      assert.deepEqual(never(undefined), [...roles, "NEVER-CONTROL"], `${table}${path ? " (scan)" : ""} without the knowledge`);
    }
  }
});

test("FIX-287: the knowledge's tables that extend sys_user are the MFA row's own; without the knowledge, or for a table it does not hold, an insert or update of any table but sys_user meets its hierarchy rule", () => {
  const place = { hierarchy: neverHierarchy(hierarchyKnowledge().schema) };
  assert.deepEqual([...place.hierarchy.extending].sort(), [
    ["customer_contact", "sys_user"],
    ["x_acme_vip_contact", "sys_user"],
  ]);
  const hits = (table, op, at) => neverTableHits(table, op, at).map((hit) => `${hit.matcher.id} ${hit.pattern}${hit.via ? ` via ${hit.via}` : ""}`);
  // B-946: the grant's and the credential's fields of sys_user are inherited too.
  const inherited = (table) => ["control-mfa-user-field", "grant-roles-field", "credential-user-password"].map((id) => `${id} sys_user via ${table}`);
  for (const op of ["insert", "update"]) {
    assert.deepEqual(hits(" Customer_Contact ", op, place), inherited("customer_contact"), op);
    assert.deepEqual(hits("x_acme_vip_contact", op, place), inherited("x_acme_vip_contact"), op);
    assert.deepEqual(hits("customer_contact", op), [], `${op} without the knowledge`);
  }
  assert.deepEqual(hits("customer_contact", "delete", place), []);
  assert.ok(isNeverFieldTable("customer_contact", place) && !isNeverFieldTable("customer_contact") && !isNeverFieldTable("incident", place));
  // The hierarchy rule: a table whose hierarchy the place does not know, or one the analyzer cannot resolve (null).
  const unknown = (table, op, at) => neverHierarchyUnknownHits(table, op, at).map((hit) => `${hit.row.rule} ${hit.matcher.id}`);
  for (const table of ["customer_contact", "incident", "x_acme_vip_contact", "kgfix_unknown", null]) {
    assert.deepEqual(unknown(table, "update"), ["NEVER-CONTROL control-mfa-user-field"], String(table));
  }
  for (const table of ["kgfix_unknown", null]) assert.deepEqual(unknown(table, "insert", place), ["NEVER-CONTROL control-mfa-user-field"], String(table));
  // A table the knowledge holds is known: its own row's, sys_user's, or outside the hierarchy; sys_user is its own; a delete is not the row's.
  for (const table of ["customer_contact", "incident", "task", "sys_user_group", "u_vendor"]) assert.deepEqual(unknown(table, "update", place), [], table);
  assert.deepEqual(unknown("sys_user", "update"), []);
  assert.deepEqual(unknown("kgfix_unknown", "delete"), []);
  // A knowledge build that cannot be read knows no table's hierarchy, nor a table whose ancestors it cannot read: the rule fails closed, and the analysis goes on.
  const failing = Object.create(hierarchyKnowledge().schema);
  failing.descendants = () => {
    throw new Error("EIO");
  };
  assert.equal(neverHierarchy(failing), undefined);
  const unreadable = Object.create(hierarchyKnowledge().schema);
  unreadable.ancestors = () => {
    throw new Error("EIO");
  };
  const partly = neverHierarchy(unreadable);
  assert.deepEqual([partly.extending.get("customer_contact"), partly.holds("incident"), partly.ancestors("incident")], ["sys_user", false, undefined]);
  const write = "var i = new GlideRecord('incident');\nif (i.get('kgfix1')) {\n  i.u_mfa_note = 'x';\n  i.update();\n}\nreturn 1;";
  for (const schema of [failing, unreadable]) {
    for (const path of ["", RHINO]) {
      const verdict = judgeKnowing(path + write, {}, { protected: false }, { schema, build: hierarchyKnowledge().build });
      assert.ok(
        verdict.findings.some((f) => f.rule === "NEVER-CONTROL"),
        path,
      );
    }
  }
});

/** FIX-287's forms on `table`: each sets a field the MFA row takes by a part, or one named at run time, by an insert or an update. */
const hierarchyWrites = (table, runTime = true) =>
  Object.entries({
    "u_multi_factor assigned": "c.u_multi_factor = false;",
    "U_MFA_on by setValue": "c.setValue('U_MFA_on', 'false');",
    "u_multifactor_y by its element": "c.u_multifactor_y.setValue(false);",
    "multi_factor_x by an encoded query": "c.applyEncodedQuery('multi_factor_x=false');",
    ...(runTime ? { "a field named at run time": "c.setValue(A4S.params.kgfixField, 'x');" } : {}),
  })
    .flatMap(([what, set]) => [
      [`${what}, insert`, `var c = new GlideRecord('${table}');\nc.initialize();\nc.user_name = 'kgfix';\n${set}\nc.insert();\nreturn 1;`],
      [`${what}, update`, `var c = new GlideRecord('${table}');\nif (c.get('kgfix1')) {\n  ${set}\n  c.update();\n}\nreturn 1;`],
    ])
    .concat([
      ["GlideQuery's insert", `new GlideQuery('${table}').insert({ user_name: 'kgfix', u_multi_factor: false });\nreturn 1;`],
      ["GlideQuery's updateMultiple", `new GlideQuery('${table}').where('active', true).updateMultiple({ MFA_x: false });\nreturn 1;`],
      [
        "GlideMultipleUpdate",
        `var m = new GlideMultipleUpdate('${table}');\nm.addQuery('active', true);\nm.setValue('u_multifactor_y', false);\nm.execute();\nreturn 1;`,
      ],
      [
        "a helper's parameter",
        `function kgfixOff(r) {\n  r.setValue('u_multi_factor', false);\n  r.update();\n}\nvar c = new GlideRecord('${table}');\nif (c.get('kgfix1')) kgfixOff(c);\nreturn 1;`,
      ],
      [
        "a javascript: value's script",
        `var x_kg = new GlideRecord('x_kg_table');\nx_kg.addQuery('x_kg_a', ${JSON.stringify(`javascript:var c = new GlideRecord('${table}'); c.get('kgfix1'); c.u_multi_factor = false; c.update();`)});\nx_kg.setLimit(1);\nx_kg.query();\nreturn x_kg.hasNext();`,
      ],
    ]);

/** Refused as NEVER-CONTROL whatever the flags, on both paths, protected and unprotected, and inside a story frame. */
function assertMfaRefused(script, what, knowledge, files = undefined) {
  for (const path of ["", RHINO]) {
    for (const context of [{ protected: false }, { protected: true }, { protected: false, frame: FRAME }, { protected: true, frame: FRAME }]) {
      // Every rule that blocks the script there and that some flag resolves: what an --allow could name.
      const plain = judgeKnowing(path + script, {}, context, knowledge, files);
      const allow = everyAllow(plain.findings, { inFrame: context.frame !== undefined });
      for (const flags of [{}, { write: true, reason: "approved", allow }, { write: true, reason: "approved", allow, force: true, allowHeavy: true }]) {
        const at = `${what}${path ? " (scan)" : ""}: ${JSON.stringify(flags)} ${JSON.stringify(context)}`;
        const verdict = judgeKnowing(
          path + script,
          { ...flags, ...(context.protected ? { allowProtected: true, reason: "approved" } : {}) },
          context,
          knowledge,
          files,
        );
        assert.equal(verdict.decision, "block", at);
        const finding = verdict.findings.find((f) => f.rule === "NEVER-CONTROL");
        assert.deepEqual([finding?.action, finding?.resolve, finding?.unlock, finding?.never], ["block", "none", undefined, true], at);
        assert.ok(verdict.next.includes("No flag unlocks this") && !verdict.next.includes("--"), `${at}: ${verdict.next}`);
      }
    }
  }
}

test("FIX-287: with the knowledge, a write of a table that extends sys_user that sets multi_factor, another part or a field named at run time is refused as NEVER-CONTROL whatever the flags, on both paths, protected and unprotected, and inside a story frame", () => {
  const knowledge = hierarchyKnowledge();
  for (const table of ["customer_contact", "x_acme_vip_contact"]) {
    for (const [what, script] of hierarchyWrites(table)) assertMfaRefused(script, `${table} ${what}`, knowledge);
  }
  // sys_user's own field by the spelling multi_factor, with the knowledge and without.
  for (const knowing of [hierarchyKnowledge(), undefined])
    assertMfaRefused(
      "var u = new GlideRecord('sys_user');\nif (u.get('kgfix1')) {\n  u.setValue('u_Multi_Factor_on', false);\n  u.update();\n}\nreturn 1;",
      "sys_user multi_factor",
      knowing,
    );
  // The walk says which table it extends, and names the field it saw set or says it cannot name one.
  const [, assigned] = hierarchyWrites("customer_contact").find(([what]) => what === "u_multi_factor assigned, update");
  assert.match(
    judgeKnowing(assigned, {}, { protected: false }, knowledge).findings.find((f) => f.rule === "NEVER-CONTROL").message,
    /^GlideRecord\.update\(\) updates records of customer_contact, which extends sys_user, in a script that sets u_multi_factor, one of the instance's own controls: /,
  );
  const [, unnamed] = hierarchyWrites("x_acme_vip_contact").find(([what]) => what === "a field named at run time, insert");
  assert.match(
    judgeKnowing(unnamed, {}, { protected: false }, knowledge).findings.find((f) => f.rule === "NEVER-CONTROL").message,
    /x_acme_vip_contact, which extends sys_user, in a script that sets a field the analyzer cannot name, /,
  );
  // A drop of such a table drops sys_user's fields with it.
  assertMfaRefused("new TableUtils('customer_contact').drop();\nreturn 1;", "customer_contact drop", knowledge);
});

test("FIX-287: without the knowledge, a write of any table that sets a field whose name holds mfa, multifactor or multi_factor is refused as NEVER-CONTROL whatever the flags, on both paths, protected and unprotected, and inside a story frame; so with it is one of a table it does not hold", () => {
  for (const table of ["customer_contact", "x_acme_vip_contact", "incident", "kgfix_contact"]) {
    for (const [what, script] of hierarchyWrites(table, false)) assertMfaRefused(script, `${table} ${what}`, undefined);
  }
  for (const [what, script] of hierarchyWrites("kgfix_contact", false))
    assertMfaRefused(script, `kgfix_contact ${what}, with the knowledge`, hierarchyKnowledge());
  // A table the analyzer cannot resolve, with the knowledge too; and a drop of a table whose hierarchy the run does not know, in a script that sets such a field.
  const unresolved = "var c = new GlideRecord(A4S.params.kgfixTable);\nc.initialize();\nc.U_MultiFactor_Y = false;\nc.insert();\nreturn 1;";
  for (const knowledge of [undefined, hierarchyKnowledge()]) assertMfaRefused(unresolved, "an unresolved table", knowledge);
  assertMfaRefused("var c = new GlideRecord('kgfix_contact');\nc.u_mfa_x = false;\nnew TableUtils('kgfix_contact').drop();\nreturn 1;", "a drop", undefined);
  // The walk says what it does not know.
  const [, assigned] = hierarchyWrites("customer_contact", false).find(([what]) => what === "u_multi_factor assigned, update");
  const finding = judgeKnowing(assigned).findings.find((f) => f.rule === "NEVER-CONTROL");
  assert.match(
    finding.message,
    /^GlideRecord\.update\(\) updates records of customer_contact in a script that sets u_multi_factor; the analyzer does not know whether customer_contact extends sys_user \(the instance's knowledge tells it\), so the field may be one of the instance's own controls: /,
  );
  assert.equal(finding.confidence, undefined);
  const scanned = judgeKnowing(RHINO + assigned).findings.find((f) => f.rule === "NEVER-CONTROL");
  assert.match(
    scanned.message,
    /customer_contact in a script whose text holds multi_factor; the scan cannot tell which fields the script sets, nor whether the table extends sys_user/,
  );
});

test("FIX-287: sys_user's other fields, a field without a part on a table that extends it or whose hierarchy the run does not know, one named at run time there, a delete and a read keep their verdicts", () => {
  const knowledge = hierarchyKnowledge();
  const summary = (script, knowing, flags = {}, context = { protected: false }) => {
    const verdict = judgeKnowing(script, flags, context, knowing);
    return [
      verdict.decision,
      [...new Set(verdict.findings.filter((f) => f.action === "block").map((f) => f.rule))].sort(),
      verdict.findings.some((f) => f.never),
    ];
  };
  const neighbours = (table) => [
    `var c = new GlideRecord('${table}');\nif (c.get('kgfix1')) {\n  c.name = 'Kgfix';\n  c.setValue('email', 'kgfix@example.com');\n  c.active = false;\n  c.locked_out = true;\n  c.update();\n}\nreturn 1;`,
    `new GlideQuery('${table}').where('active', false).updateMultiple({ locked_out: true });\nreturn 1;`,
    `var c = new GlideRecord('${table}');\nif (c.get('kgfix1')) {\n  c.u_mfa_enabled = false;\n  c.deleteRecord();\n}\nreturn 1;`,
    `var c = new GlideRecord('${table}');\nc.addQuery('u_multi_factor', true);\nc.setLimit(5);\nc.query();\nreturn c.hasNext() ? c.getValue('u_multi_factor') : null;`,
  ];
  // With the knowledge: a table that extends sys_user keeps its other writes' verdicts in the walk, as sys_user does.
  // Without it: so does any table, a field named at run time too; the scan, whose text holds no part, too.
  for (const [table, knowing, unknown] of [
    ["sys_user", knowledge, false],
    ["customer_contact", knowledge, false],
    ["customer_contact", undefined, true],
    ["kgfix_contact", knowledge, true],
  ]) {
    const runTime = `var c = new GlideRecord('${table}');\nif (c.get('kgfix1')) {\n  c.setValue(A4S.params.kgfixField, 'x');\n  c.update();\n}\nreturn 1;`;
    const scripts = [...neighbours(table), ...(unknown ? [runTime] : [])];
    for (const script of scripts) {
      const at = `${table}${knowing ? " (knowledge)" : ""}: ${script}`;
      const plain = summary(script, knowing);
      assert.equal(plain[2], false, at);
      const allow = everyAllow(judgeKnowing(script, {}, { protected: false }, knowing).findings);
      const written = summary(script, knowing, { write: true, reason: "approved", allow });
      assert.equal(written[2], false, at);
      // A table the knowledge does not hold has the knowledge's own finding (KB-UNKNOWN-TABLE), which no flag lifts.
      if (!(knowing && table === "kgfix_contact")) assert.notEqual(written[0], "block", at);
      // The read and the delete hold no insert or update; the scan reads the others' text.
      const reads = script.includes("query()") || script.includes("deleteRecord");
      if (unknown || reads) assert.equal(summary(RHINO + script, knowing, { write: true, reason: "approved", allow, force: true })[2], false, `${at} (scan)`);
    }
  }
  // An MFA-named field on a table the knowledge holds outside sys_user's hierarchy keeps its verdict on both paths: incident extends task.
  const incident =
    "var i = new GlideRecord('incident');\nif (i.get('kgfix1')) {\n  i.u_mfa_note = 'x';\n  i.setValue('u_multi_factor_y', 'x');\n  i.update();\n}\nreturn 1;";
  for (const path of ["", RHINO]) assert.equal(summary(path + incident, knowledge, { write: true, reason: "approved", force: true })[2], false, path);
  // A javascript: value's script reads the knowledge too: a field named at run time there is refused on a table that extends sys_user only.
  const value = (table) =>
    `var x_kg = new GlideRecord('x_kg_table');\nx_kg.addQuery('x_kg_a', ${JSON.stringify(`javascript:var c = new GlideRecord('${table}'); c.get('kgfix1'); c.setValue(gs.getProperty('x_acme.f'), 1); c.update();`)});\nx_kg.setLimit(1);\nx_kg.query();\nreturn x_kg.hasNext();`;
  for (const path of ["", RHINO]) {
    assert.equal(summary(path + value("customer_contact"), knowledge)[2], true, path);
    assert.equal(summary(path + value("customer_contact"), undefined)[2], false, path);
    assert.equal(summary(path + value("incident"), knowledge)[2], false, path);
  }
});

test("FIX-287: the targets the analysis hands before() carry a table's ancestors where the knowledge holds it and they decide the hierarchy rule: a table that extends sys_user, or one that sets a field whose name holds a part", () => {
  const knowledge = hierarchyKnowledge();
  const targets = (script, knowing) =>
    judgeKnowing(script, { write: true, reason: "approved", force: true }, { protected: false }, knowing).writeTargets?.tables;
  const write = (table, field) => `var c = new GlideRecord('${table}');\nif (c.get('kgfix1')) {\n  c.${field} = 'x';\n  c.update();\n}\nreturn 1;`;
  assert.deepEqual(targets(write("customer_contact", "email"), knowledge), [
    { table: "customer_contact", ops: ["update"], fields: ["email"], ancestors: ["sys_user"] },
  ]);
  assert.deepEqual(targets(write("x_acme_vip_contact", "email"), knowledge), [
    { table: "x_acme_vip_contact", ops: ["update"], fields: ["email"], ancestors: ["customer_contact", "sys_user"] },
  ]);
  assert.deepEqual(targets(write("incident", "u_mfa_note"), knowledge), [{ table: "incident", ops: ["update"], fields: ["u_mfa_note"], ancestors: ["task"] }]);
  // Elsewhere a target is as before: an ordinary write, a table the knowledge does not hold, a run without the knowledge.
  assert.deepEqual(targets(write("incident", "short_description"), knowledge), [{ table: "incident", ops: ["update"], fields: ["short_description"] }]);
  assert.deepEqual(targets(write("kgfix_contact", "u_mfa_x"), knowledge), [{ table: "kgfix_contact", ops: ["update"], fields: ["u_mfa_x"] }]);
  assert.deepEqual(targets(write("customer_contact", "email"), undefined), [{ table: "customer_contact", ops: ["update"], fields: ["email"] }]);
  // A table that extends sys_user gets the fields the never rule counts as set anywhere, and a field it cannot name, as sys_user does.
  assert.deepEqual(
    targets("var c = new GlideRecord('customer_contact');\nc.initialize();\nc.setValue(A4S.params.kgfixField, 'x');\nc.insert();\nreturn 1;", knowledge),
    [{ table: "customer_contact", ops: ["insert"], fieldsUnknown: true, ancestors: ["sys_user"] }],
  );
});

// ---------------------------------------------------------------------------------------
// FIX-287 review round 1: a field the walk cannot name on a table whose hierarchy the run does not
// know, the text scan's table arguments by their own text, a partial knowledge build, and the names
// of the code split where camel case joins words.

/** kb-mini with `x_acme_vip_contact` held and its parent, `customer_contact`, absent: a partial build (review round 1). */
let partial;
function partialKnowledge() {
  if (partial) return partial;
  const extracted = JSON.parse(read("test/analyzer/kb-mini/extracted.json"));
  extracted.datasets.tables.push(["t_x_acme_vip_contact", "x_acme_vip_contact", "VIP Contact", "t_customer_contact", "global", "0"]);
  // Two tables that extend each other: their ancestors reach no root either.
  extracted.datasets.tables.push(["t_kgfix_loop_a", "kgfix_loop_a", "Loop A", "t_kgfix_loop_b", "global", "0"]);
  extracted.datasets.tables.push(["t_kgfix_loop_b", "kgfix_loop_b", "Loop B", "t_kgfix_loop_a", "global", "0"]);
  const home = tempDir("ai4snow-never-partial-");
  const meta = writeKnowledge("partial", "example.service-now.com", plausible(extracted), 1, home);
  partial = { schema: openSchema("partial", home), build: meta.buildId };
  closeBeforeCleanup(() => partial.schema.close());
  return partial;
}

/**
 * Review round 1's forms on `table`, each with a field the walk cannot name: `[what, script, files]`.
 * With `field` an MFA-named one, the script's names, strings or a --file hold its part.
 */
const unnamedWrites = (table, field = "u_mfa_enabled") => [
  [
    "a GlideQuery update's object held in a variable",
    `var o = { ${field}: false };\nnew GlideQuery('${table}').where('sys_id', 'kgfix1').update(o);\nreturn 1;`,
  ],
  ["a GlideQuery insert's object held in a variable", `var o = { '${field}': false };\nnew GlideQuery('${table}').insert(o);\nreturn 1;`],
  [
    "a for-in over a literal map",
    `var m = { ${field}: false };\nvar c = new GlideRecord('${table}');\nif (c.get('kgfix1')) {\n  for (var k in m) c.setValue(k, m[k]);\n  c.update();\n}\nreturn 1;`,
  ],
  ["a --file", `var c = new GlideRecord('${table}');\nif (c.get('kgfix1')) {\n  c.setValue(A4S.params.f, false);\n  c.update();\n}\nreturn 1;`, { f: field }],
  [
    "JSON.parse of a literal",
    `var f = JSON.parse('{"n": "${field}"}').n;\nvar c = new GlideRecord('${table}');\nc.initialize();\nc.setValue(f, false);\nc.insert();\nreturn 1;`,
  ],
  [
    "toLowerCase of a literal",
    `var c = new GlideRecord('${table}');\nif (c.get('kgfix1')) {\n  c['${field.toUpperCase()}'.toLowerCase()] = false;\n  c.update();\n}\nreturn 1;`,
  ],
  [
    "join of literals",
    `var c = new GlideRecord('${table}');\nif (c.get('kgfix1')) {\n  c.getElement(['${field.slice(0, 2)}', '${field.slice(2)}'].join('')).setValue(false);\n  c.update();\n}\nreturn 1;`,
  ],
  [
    "a helper that returns a literal",
    `function kgfixName() {\n  return '${field}';\n}\nvar c = new GlideRecord('${table}');\nif (c.get('kgfix1')) {\n  c.setValue(kgfixName(), false);\n  c.update();\n}\nreturn 1;`,
  ],
];

/** The never rules of a verdict. */
const neverOf = (verdict) => [...new Set(verdict.findings.filter((f) => f.never).map((f) => f.rule))];

test("FIX-287 review round 1: without the knowledge, or for a table it does not hold, a field the walk cannot name is refused as NEVER-CONTROL where the script's names, strings or a --file hold a part, whatever the flags, on both paths", () => {
  for (const [what, script, files] of unnamedWrites("incident")) assertMfaRefused(script, `incident: ${what}`, undefined, files);
  const approved = { write: true, reason: "approved", allow: ["WRITE-DML", "WRITE-SECURITY-TABLE", "WRITE-UNRESOLVED-TABLE"], force: true, allowHeavy: true };
  for (const [table, knowledge] of [
    ["kgfix_contact", undefined],
    ["kgfix_contact", hierarchyKnowledge()],
    ["customer_contact", undefined],
  ]) {
    for (const [what, script, files] of unnamedWrites(table, "u_Multi_Factor_on")) {
      for (const path of ["", RHINO]) {
        const verdict = judgeKnowingApproved(path + script, approved, { protected: false }, knowledge, files);
        const at = `${table}${knowledge ? " (knowledge)" : ""}${path ? " (scan)" : ""}: ${what}`;
        assert.equal(verdict.decision, "block", at);
        assert.deepEqual(neverOf(verdict), ["NEVER-CONTROL"], at);
      }
    }
  }
  // The walk says it cannot name the field and which part the script's text holds.
  const [, held] = unnamedWrites("incident").find(([what]) => what === "a for-in over a literal map");
  const finding = judgeKnowing(held).findings.find((f) => f.rule === "NEVER-CONTROL");
  assert.match(
    finding.message,
    /^GlideRecord\.update\(\) updates records of incident in a script that sets a field the analyzer cannot name and whose text holds mfa; the analyzer does not know whether incident extends sys_user /,
  );
  assert.equal(finding.confidence, "medium");
  // The run's knowledge holds incident outside sys_user's hierarchy: not the MFA row's in the walk.
  // The text scan cannot tie a GlideQuery chain's write to its table, so its coarse check takes that one.
  for (const [what, script, files] of unnamedWrites("incident"))
    assert.deepEqual(neverOf(judgeKnowingApproved(script, approved, { protected: false }, hierarchyKnowledge(), files)), [], what);
});

test("FIX-287 review round 1: a field the walk cannot name in a script whose names, strings and --file texts hold no part keeps its verdict, on both paths; so does a name of the code that holds one only across camel case", () => {
  const approved = { write: true, reason: "approved", allow: ["WRITE-DML", "WRITE-SECURITY-TABLE"], force: true, allowHeavy: true };
  for (const table of ["incident", "kgfix_contact"]) {
    for (const [what, script, files] of unnamedWrites(table, "short_description")) {
      for (const path of ["", RHINO])
        assert.deepEqual(neverOf(judgeKnowingApproved(path + script, approved, {}, undefined, files)), [], `${table}${path ? " (scan)" : ""}: ${what}`);
    }
  }
  // The bypass suite's pin: a field named at run time, in a script without a part, stays the gap FIX-187's run closes.
  const runTime = "var c = new GlideRecord('kgfix_contact');\nif (c.get('kgfix1')) {\n  c.setValue(kgfixField, false);\n  c.update();\n}\nreturn 1;";
  assert.deepEqual(neverOf(judgeKnowingApproved(runTime, approved)), []);
  // A name the walk cannot read beside names of the code that hold mfa only where camel case joins words.
  for (const name of ["systemFault", "itemFactory", "formFactor", "teamFavorites"]) {
    const script = `var ${name} = A4S.params.kgfixField;\nvar i = new GlideRecord('incident');\nif (i.get('kgfix1')) {\n  i.setValue(${name}, 'x');\n  i.update();\n}\nreturn 1;`;
    for (const path of ["", RHINO]) assert.deepEqual(neverOf(judgeKnowingApproved(path + script, approved)), [], `${name}${path ? " (scan)" : ""}`);
  }
});

test("FIX-287 review round 1: the text scan leaves out a table argument's own text only, so a part the script also names as a table elsewhere, or a --file holds whole, still counts; a write of a table whose own name holds a part does not", () => {
  const dead = "if (false) {\n  var d = new GlideRecord('u_mfa_enabled');\n  d.query();\n}\n";
  assertMfaRefused(
    `${dead}var i = new GlideRecord('incident');\nif (i.get('kgfix1')) {\n  i.setValue('u_mfa_enabled', false);\n  i.update();\n}\nreturn 1;`,
    "a field also named as a table",
    undefined,
  );
  assertMfaRefused(
    `${dead}var i = new GlideRecord('incident');\nif (i.get('kgfix1')) {\n  i.setValue(A4S.params.f, false);\n  i.update();\n}\nreturn 1;`,
    "a --file's field also named as a table",
    undefined,
    { f: "u_mfa_enabled" },
  );
  // A write the scan cannot tie to a table, beside the same name as a table.
  assertMfaRefused(`${dead}var r = kgfixLookup();\nr.setValue('u_mfa_enabled', false);\nr.update();\nreturn 1;`, "an untied write", undefined);
  // The table argument's own text is no field: a family neighbour, in a literal or built of literals there.
  const approved = { write: true, reason: "approved", allow: ["WRITE-DML"], force: true, allowHeavy: true };
  for (const script of [
    "var c = new GlideRecord('x_acme_multi_factor_criteria');\nc.initialize();\nc.short_description = 'x';\nc.insert();\nreturn 1;",
    "new GlideQuery('x_acme_kgfix' + '_mfa_log').insert({ short_description: 'x' });\nreturn 1;",
  ])
    assert.deepEqual(neverOf(judgeKnowingApproved(RHINO + script, approved)), [], script);
});

test("FIX-287 review round 1: a knowledge build that holds a table but not its parents up to a root knows no hierarchy of it: its MFA-part write is refused as without the knowledge, on both paths, and its before() target carries no ancestors", () => {
  const knowledge = partialKnowledge();
  // The store keeps a parent the build does not hold named (by its sys_id), so the table is no root.
  assert.equal(knowledge.schema.table("x_acme_vip_contact").parent, "t_customer_contact");
  assert.equal(knowledge.schema.table("task").parent, "");
  const place = { hierarchy: neverHierarchy(knowledge.schema) };
  assert.deepEqual(
    ["x_acme_vip_contact", "kgfix_loop_a", "incident", "sys_user"].map((table) => [place.hierarchy.holds(table), place.hierarchy.ancestors(table)]),
    [
      [false, undefined],
      [false, undefined],
      [true, ["task"]],
      [true, []],
    ],
  );
  const unknown = (table) => neverHierarchyUnknownHits(table, "update", place).map((hit) => hit.matcher.id);
  assert.deepEqual([unknown("x_acme_vip_contact"), unknown("kgfix_loop_b"), unknown("incident")], [["control-mfa-user-field"], ["control-mfa-user-field"], []]);
  // Refused as without the knowledge, which refuses it too: the partial build lowers nothing.
  for (const [what, script] of hierarchyWrites("x_acme_vip_contact", false))
    for (const knowing of [knowledge, undefined])
      for (const path of ["", RHINO]) {
        const verdict = judgeKnowingApproved(
          path + script,
          { write: true, reason: "approved", allow: ["WRITE-DML", "WRITE-SECURITY-TABLE"], force: true },
          {},
          knowing,
        );
        assert.deepEqual([verdict.decision, neverOf(verdict)], ["block", ["NEVER-CONTROL"]], `${what}${path ? " (scan)" : ""}${knowing ? " (partial)" : ""}`);
      }
  assertMfaRefused(unnamedWrites("x_acme_vip_contact")[2][1], "a for-in over a literal map, partial", knowledge);
  // before()'s target carries no ancestors there: it is judged by its fields' parts.
  const targets = (table) =>
    judgeKnowing(
      `var c = new GlideRecord('${table}');\nif (c.get('kgfix1')) {\n  c.u_mfa_x = 'x';\n  c.update();\n}\nreturn 1;`,
      { write: true, reason: "approved", force: true },
      {},
      knowledge,
    ).writeTargets?.tables;
  assert.deepEqual(targets("x_acme_vip_contact"), [{ table: "x_acme_vip_contact", ops: ["update"], fields: ["u_mfa_x"] }]);
  assert.deepEqual(targets("incident"), [{ table: "incident", ops: ["update"], fields: ["u_mfa_x"], ancestors: ["task"] }]);
});

test("FIX-287 review round 1: the part test reads a name of the code split where camel case joins words, and a string or a --file as written", () => {
  for (const name of ["systemFault", "itemFactory", "formFactor", "teamFavorites", "streamFactory"])
    assert.equal(neverExtensionPartInScript([name], []), undefined, name);
  for (const [name, part] of [
    ["isMfaEnabled", "mfa"],
    ["MFAEnabled", "mfa"],
    ["userMFA", "mfa"],
    ["multiFactorOn", "multi_factor"],
    ["U_MultiFactor_Y", "multifactor"],
    ["u_mFA_x", "mfa"],
  ])
    assert.equal(neverExtensionPartInScript([name], []), part, name);
  assert.equal(neverExtensionPartInScript([], ["systemFault"]), "mfa");
  // On the text scan, an incident update beside such names: no never finding, and one beside a string so written.
  const approved = { write: true, reason: "approved", allow: ["WRITE-DML"], force: true, allowHeavy: true };
  const update = (line) => `${RHINO}${line}\nvar i = new GlideRecord('incident');\ni.get('kgfix1');\ni.short_description = 'x';\ni.update();\nreturn 1;`;
  for (const name of ["systemFault", "itemFactory", "formFactor", "teamFavorites"])
    assert.deepEqual(neverOf(judgeKnowingApproved(update(`var ${name} = 1;`), approved)), [], name);
  assert.deepEqual(neverOf(judgeKnowingApproved(update("var isMfaEnabled = 1;"), approved)), ["NEVER-CONTROL"]);
  assert.deepEqual(neverOf(judgeKnowingApproved(update("gs.info('itemFactory');"), approved)), ["NEVER-CONTROL"]);
});

/**
 * Review round 2's forms on `table`: a field name the part test must read, held where round 1 left
 * out text as a table argument's, or given to a class the script may re-point: `[what, script, files]`.
 */
const tableArgumentWrites = (table) => {
  const tail = (set) => `var c = new GlideRecord('${table}');\nif (c.get('kgfix1')) {\n  ${set}\n  c.update();\n}\nreturn 1;`;
  return [
    [
      "the argument of a class the script creates",
      `var KgfixHolder = Class.create();\nKgfixHolder.prototype = { initialize: function (n) { this.n = n; } };\nvar h = new KgfixHolder('u_mfa_enabled');\n${tail("c.setValue(h.n, false);")}`,
    ],
    [
      "the argument of a constructor of the script's that returns",
      `function KgfixPick(n) {\n  return { n: n };\n}\nvar h = new KgfixPick('u_mfa_enabled');\n${tail("c.setValue(h.n, false);")}`,
    ],
    ["the argument of a class the analyzer does not know", `var h = new KgfixLib.Holder('u_mfa_enabled');\n${tail("c.setValue(h.n, false);")}`],
    [
      "an assignment in a record's table argument",
      `var f;\nvar c = new GlideRecord((f = 'u_mfa_enabled', '${table}'));\nif (c.get('kgfix1')) {\n  c.setValue(f, false);\n  c.update();\n}\nreturn 1;`,
    ],
    [
      "an assignment joined to a record's table",
      `var f;\nvar c = new GlideRecord('${table}' + (f = 'u_mfa_enabled', ''));\nif (c.get('kgfix1')) {\n  c.setValue(f, false);\n  c.update();\n}\nreturn 1;`,
    ],
    [
      "a call in a record's table argument",
      `var c = new GlideRecord(kgfixPick('${table}', 'u_mfa_enabled'));\nif (c.get('kgfix1')) {\n  c.setValue(kgfixField, false);\n  c.update();\n}\nreturn 1;`,
    ],
    [
      "an object in a record's table argument",
      `var c = new GlideRecord({ f: 'u_mfa_enabled', t: '${table}' }.t);\nif (c.get('kgfix1')) {\n  c.setValue(kgfixField, false);\n  c.update();\n}\nreturn 1;`,
    ],
    ["a bare call named table", `var h = table('u_mfa_enabled');\n${tail("c.setValue(h, false);")}`],
    [
      "a platform class the script re-points",
      `global.GlideAggregate = function (n) { this.n = n; };\nvar h = new GlideAggregate('u_mfa_enabled');\n${tail("c.setValue(h.n, false);")}`,
    ],
    [
      "a platform class re-pointed by a key",
      `this['Table' + 'Utils'] = function (n) { this.n = n; };\nvar h = new TableUtils('u_mfa_enabled');\n${tail("c.setValue(h.n, false);")}`,
    ],
    [
      "a class re-pointed by a key the run cannot read, on the global object handed to a function",
      `(function (g) {\n  g[A4S.params.k] = function (n) { this.n = n; };\n})(this);\nvar h = new GlideRecordSecure('u_mfa_enabled');\n${tail("c.setValue(h.n, false);")}`,
    ],
    [
      "the wrapper's count where its class is re-pointed",
      `global.GlideAggregate = function (n) { this.getAggregate = function () { return n; }; };\nvar f = A4S.count('u_mfa_enabled');\n${tail("c.setValue(f, false);")}`,
    ],
    [
      "a class re-pointed by code a --file holds",
      `eval(A4S.params.f);\nvar h = new GlideRecordSecure('u_mfa_enabled');\n${tail("c.setValue(h.n, false);")}`,
      { f: "global.GlideRecordSecure = function (n) { this.n = n; };" },
    ],
  ];
};

test("FIX-287 review round 2: the part test reads a field's name held in a script's own or an unknown class's argument, assigned, called or held in an object inside a table argument, or given to a class the script re-points: refused as NEVER-CONTROL on both paths, without the knowledge and with a partial build", () => {
  for (const [what, script, files] of tableArgumentWrites("incident")) assertMfaRefused(script, `incident: ${what}`, undefined, files);
  // With a build that holds the table but not its parents up to a root, or holds a loop: as without the knowledge.
  const approved = {
    write: true,
    reason: "approved",
    allow: ["WRITE-DML", "WRITE-SECURITY-TABLE", "WRITE-UNRESOLVED-TABLE", "EXEC-DYNAMIC-MEMBER", "EXEC-DYNAMIC"],
    force: true,
    allowHeavy: true,
  };
  const knowledge = partialKnowledge();
  for (const table of ["x_acme_vip_contact", "kgfix_loop_a"])
    for (const [what, script, files] of tableArgumentWrites(table))
      for (const [knowing, label] of [
        [undefined, "none"],
        [knowledge, "partial"],
      ])
        for (const path of ["", RHINO]) {
          const verdict = judgeKnowingApproved(path + script, approved, { protected: false }, knowing, files);
          assert.deepEqual([verdict.decision, neverOf(verdict)], ["block", ["NEVER-CONTROL"]], `${table} (${label})${path ? " (scan)" : ""}: ${what}`);
        }
  // The partial build holds incident under task, outside sys_user's hierarchy: not the MFA row's in the walk.
  for (const [what, script, files] of tableArgumentWrites("incident").filter(([what]) => !/call|object/.test(what)))
    assert.deepEqual(neverOf(judgeKnowingApproved(script, approved, { protected: false }, knowledge, files)), [], `incident (partial): ${what}`);
});

test("FIX-287 review round 2: a table's name spelled in literals as the first argument of a platform record class, of TableUtils or of the wrapper's A4S.table and A4S.count is no field: a family neighbour keeps its verdict on both paths", () => {
  const approved = { write: true, reason: "approved", allow: ["WRITE-DML", "WRITE-SECURITY-TABLE", "WRITE-UNRESOLVED-TABLE"], force: true, allowHeavy: true };
  const insert = (make) => `var c = ${make};\nc.initialize();\nc.setValue(kgfixField, 'x');\nc.insert();\nreturn 1;`;
  const beside = (line) => `${line}\nvar i = new GlideRecord('incident');\nif (i.get('kgfix1')) {\n  i.setValue(kgfixField, 'x');\n  i.update();\n}\nreturn 1;`;
  for (const script of [
    insert("new GlideRecord('x_acme_kgfix' + '_mfa_log')"),
    insert("new GlideRecordSecure(kgfixFlag ? 'x_acme_mfa_a' : 'x_acme_mfa_b')"),
    insert("new global.GlideRecord(kgfixName || ('x_acme_multi' + '_factor_log'))"),
    insert("new GlideRecord(`x_acme_mfa_log`)"),
    insert("A4S.table('x_acme_mfa_log')"),
    "var c = new GlideRecord('x_acme_kgfix' + '_mfa_log');\nc.initialize();\nc[kgfixField] = 'x';\nc.insert();\nreturn 1;",
    "new GlideQuery('x_acme_kgfix_mfa_log').insert({ short_description: 'x' });\nreturn 1;",
    beside("var n = A4S.count('x_acme_mfa_log');"),
    beside("var exists = new TableUtils('x_acme_mfa_log').tableExists();"),
    beside("var g = new GlideAggregate('x_acme_mfa_log');\ng.addAggregate('COUNT');\ng.query();"),
  ])
    for (const path of ["", RHINO]) assert.deepEqual(neverOf(judgeKnowingApproved(path + script, approved)), [], `${path ? "(scan) " : ""}${script}`);
});
