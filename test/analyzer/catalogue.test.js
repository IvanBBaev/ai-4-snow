import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { parse } from "acorn";
import { createSource, parseSource } from "../../build/analyzer/index.js";
import { walk } from "../../build/analyzer/walk.js";
import { DANGEROUS_RULES } from "../../build/analyzer/rules/dangerous.js";
import {
  CATALOGUE,
  EFFECT_RULES,
  ES_FEATURES,
  HOT_TABLES,
  SECRET_PATTERNS,
  SERVER_GLOBALS,
  CODE_TABLES,
  NAMED_GROUP_RULES,
  catalogueEntries,
  closedClass,
  codeTableEntry,
  isScriptType,
  effectsAt,
  hotTable,
  isCredentialTable,
  isPiiField,
  isReservedPropertyWord,
  isSecretFieldName,
  isSecretFieldType,
  knownClass,
  lookupBareMethod,
  lookupGlobal,
  hasMethods,
  globalsNamed,
  lookupMethod,
  matchesPattern,
  missingBuiltins,
  scopeNamespace,
  secretValueKind,
  serverGlobal,
  tableEffects,
  unsupportedFeatures,
} from "../../build/analyzer/api.js";
import { HUGE_TABLES, hugeTable } from "../../build/analyzer/rules/perf.js";
import { UPDATE_CAPTURE, updateCapture } from "../../build/analyzer/rules/write.js";
import { uninstrumentedEnv } from "../support/timing.mjs";
import { tempDir } from "../support/tmp.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const DATA_FILES = ["glide-api", "server-globals", "hot-tables", "es-features", "secret-patterns", "code-tables"];
const { $comment: _, ...FIXTURES } = JSON.parse(readFileSync(new URL("./catalogue-fixtures.json", import.meta.url), "utf8"));

// Every effect a script triggers: method and global matches, plus the table entries of
// the tables a matched write names.
function effectsOf(script) {
  const parsed = parseSource(createSource(script));
  assert.ok(parsed.ok, `the fixture must parse: ${script}`);
  const matches = [];
  const collect = (node, ctx) => matches.push(...effectsAt(node, ctx));
  walk(parsed.program, [{ name: "collect", enter: { CallExpression: collect, Identifier: collect, MemberExpression: collect } }]);
  return matches;
}

function effectIds(script) {
  const ids = new Set();
  for (const match of effectsOf(script)) {
    ids.add(match.entry.id);
    for (const table of match.tables) if (table) for (const entry of tableEffects(table)) ids.add(entry.id);
  }
  return [...ids];
}

/** Catalogue entries with no fixture; the generated coverage tests below fail on each. */
function missingFixtures(entries, fixtures) {
  return entries.filter((entry) => typeof fixtures[entry.id] !== "string").map((entry) => entry.id);
}

// ---------------------------------------------------------------------------------------
// Generated coverage: one test per catalogue entry.

for (const entry of catalogueEntries()) {
  test(`catalogue coverage: ${entry.id} has a fixture that resolves to it`, () => {
    const script = FIXTURES[entry.id];
    assert.equal(typeof script, "string", `no fixture for catalogue entry ${entry.id} in test/analyzer/catalogue-fixtures.json`);
    assert.ok(effectIds(script).includes(entry.id), `fixture of ${entry.id} resolves to ${effectIds(script).join(", ")}`);
  });
}

test("catalogue coverage: the check reports an entry without a fixture (test of the test)", () => {
  const entries = [...catalogueEntries(), { id: "GlideRecord.planted", kind: "method" }];
  assert.deepEqual(missingFixtures(entries, FIXTURES), ["GlideRecord.planted"]);
  assert.deepEqual(missingFixtures(catalogueEntries(), FIXTURES), []);
});

test("catalogue coverage: every fixture names a catalogue entry", () => {
  const ids = new Set(catalogueEntries().map((entry) => entry.id));
  assert.deepEqual(
    Object.keys(FIXTURES).filter((id) => !ids.has(id)),
    [],
  );
});

// ---------------------------------------------------------------------------------------
// Every reviews/07 §4.2 API is present with an effect.

const SECTION_4_2 = [
  [
    "WRITE-DML",
    ["GlideRecord", "insert"],
    ["GlideRecord", "update"],
    ["GlideRecord", "deleteRecord"],
    ["GlideRecord", "insertWithReferences"],
    ["GlideRecord", "updateWithReferences"],
    ["GlideRecordSecure", "insert"],
    ["GlideRecordSecure", "update"],
    ["GlideRecordSecure", "deleteRecord"],
    ["GlideQuery", "insert"],
    ["GlideQuery", "update"],
    ["GlideQuery", "insertOrUpdate"],
  ],
  [
    "WRITE-BULK",
    ["GlideRecord", "updateMultiple"],
    ["GlideRecord", "deleteMultiple"],
    ["GlideQuery", "updateMultiple"],
    ["GlideQuery", "deleteMultiple"],
    ["GlideMultipleUpdate"],
    ["GlideMultipleDelete"],
  ],
  ["WRITE-NO-WORKFLOW", ["GlideRecord", "setWorkflow"], ["GlideRecord", "setUseEngines"]],
  ["WRITE-AUTOSYSFIELDS", ["GlideRecord", "autoSysFields"], ["GlideRecord", "setForceUpdate"]],
  ["WRITE-PROPERTY", ["gs", "setProperty"], ["GlideProperties", "set"], ["table", "sys_properties"]],
  [
    "WRITE-SCHEMA",
    ["GlideTableCreator"],
    ["GlideDBUtil"],
    ["GlideTableDescriptor"],
    ["GlideDBObjectManager"],
    ["GlidePluginManager", "activatePlugin"],
    // B-035: TableUtils's three documented drops, and any other drop method by the prefix.
    ["TableUtils", "drop"],
    ["TableUtils", "dropAndClean"],
    ["TableUtils", "dropTableAndExtensions"],
    ["TableUtils", "dropTableAndSequence"],
    ["table", "sys_db_object"],
    ["table", "sys_dictionary"],
    ["table", "sys_dictionary_override"],
  ],
  // The never list refuses switching and the set's lifecycle (B-259); these entries keep their W
  // finding for a receiver the analyzer cannot type. saveRecord is X (WRITE-UPDATESET-ADD).
  ["WRITE-UPDATESET", ["GlideUpdateSet", "set"], ["GlideUpdateSet", "create"], ["table", "sys_update_set"], ["table", "sys_update_xml"]],
  ["WRITE-UPDATESET-ADD", ["GlideUpdateManager2", "saveRecord"]],
  ["WRITE-PREFERENCE", ["GlideUser", "savePreference"], ["GlideUser", "setPreference"]],
  [
    "WRITE-SECURITY-TABLE",
    ...[
      "sys_user_has_role",
      "sys_user_grmember",
      "sys_user_role",
      "sys_user_role_contains",
      "sys_security_acl",
      "sys_security_acl_role",
      "sys_user",
      "sys_properties",
      "sys_scope",
      "sys_scope_privilege",
      "sys_plugins",
      "sys_auth_profile_basic",
      "oauth_entity",
      "sys_certificate",
      "sys_ui_section",
      "sys_update_set",
    ].map((table) => ["table", table]),
  ],
  // The named groups give their own rule IDs (B-259; OD-35 C11): code tables by code-tables.json.
  [
    "WRITE-CODE",
    ...["sys_script", "sys_script_include", "sys_script_client", "sys_ui_action", "sys_ui_policy", "sys_ui_policy_action", "sys_choice", "sp_widget"].map(
      (table) => ["table", table],
    ),
  ],
  ["EXEC-REMOTE-MID", ["table", "ecc_queue"], ["table", "ecc_agent"], ["table", "ecc_agent_script_include"], ["JavascriptProbe"]],
  ["SIDE-EVENT", ["gs", "eventQueue"], ["gs", "eventQueueScheduled"]],
  [
    "SIDE-FLOW",
    ...["startFlow", "executeFlow", "startSubflow", "executeSubflow", "startAction", "executeAction", "getRunner"].map((method) => ["sn_fd.FlowAPI", method]),
    ["Workflow", "startFlow"],
    ["workflow.scratchpad"],
  ],
  [
    "SIDE-ATTACHMENT",
    ...["write", "writeBase64", "writeContentStream", "deleteAttachment", "copy", "deleteAll"].map((method) => ["GlideSysAttachment", method]),
  ],
  [
    "SIDE-OUTBOUND",
    ["sn_ws.RESTMessageV2"],
    ["sn_ws.SOAPMessageV2"],
    ["GlideHTTPRequest"],
    ["GlideHTTPClient"],
    ["sn_ws.RESTMessageV2", "execute"],
    ["sn_ws.RESTMessageV2", "executeAsync"],
    ["sn_ws.SOAPMessageV2", "execute"],
    ["sn_ws.SOAPMessageV2", "executeAsync"],
  ],
  ["SIDE-EMAIL", ["GlideEmailOutbound"], ["table", "sys_email"]],
  ["EXEC-DYNAMIC", ["eval"], ["Function"], ["GlideEvaluator"], ["GlideScopedEvaluator"], ["gs", "include"], ["setTimeout"]],
  ["EXEC-JAVA", ["Packages.java.lang.System"], ["java.lang.System"], ["JavaImporter"], ["java.lang.Class", "forName"]],
  [
    "EXEC-ASYNC-JOB",
    ["gs", "executeNow"],
    ["SncTriggerSynchronizer", "executeNow"],
    ["GlideRunScriptJob"],
    ["ScheduleOnce"],
    ["table", "sysauto_script"],
    ["table", "sys_trigger"],
  ],
  [
    "SEC-DECRYPT",
    ["GlideEncrypter", "decrypt"],
    ["GlideEncrypter", "encrypt"],
    ["GlideElement", "getDecryptedValue"],
    ["GlideCertificateEncryption"],
    ["sn_kmf_ns.KMFCryptoOperation"],
  ],
  [
    "SEC-IMPERSONATE",
    ["GlideSession", "impersonate"],
    ["GlideImpersonate"],
    ["GlideImpersonate", "onlineImpersonate"],
    ["GlideSession", "loadUserByName"],
    ["GlideSession", "loadUserByID"],
  ],
  ["SEC-SESSION-MUTATION", ...["putProperty", "putClientData", "setStrictQuery", "setLanguage", "clearClientData"].map((method) => ["GlideSession", method])],
  ["SEC-CACHE-FLUSH", ["gs", "cacheFlush"], ["GlideCacheManager", "flush"], ["GlideCacheManager", "flushTable"]],
  // B-026: building or starting an ATF executor.
  ["EXEC-ATF", ["sn_atf.ScheduledRunsExecutor"], ["sn_atf.ExecuteUserTest"], ["sn_atf.ScheduledRunsExecutor", "start"], ["sn_atf.ExecuteUserTest", "start"]],
];

const lookup = ([first, second]) => {
  if (first === "table") return tableEffects(second);
  if (second === undefined) return lookupGlobal(first);
  return lookupMethod(first, second);
};

for (const [rule, ...apis] of SECTION_4_2) {
  test(`§4.2 ${rule}: every API is catalogued with an effect`, () => {
    for (const api of apis) {
      const entries = lookup(api).filter((entry) => (entry.rules ?? [entry.rule]).includes(rule));
      assert.ok(entries.length > 0, `${api.join(" ")} has no ${rule} entry`);
      for (const entry of entries) assert.match(entry.effect, /\w/, `${entry.id} names its effect`);
    }
  });
}

test("§4.2: reads named in the table are catalogued without a rule", () => {
  for (const method of ["getContent", "getContentBase64", "getContentStream"]) {
    assert.deepEqual(
      lookupMethod("GlideSysAttachment", method).map((e) => e.rule),
      [null],
    );
  }
});

// ---------------------------------------------------------------------------------------
// TableUtils (B-035; OD-53 I4-U4)

const TABLE_UTILS_PAGE = "https://www.servicenow.com/docs/r/australia/api-reference/server-api-reference/c_TableUtilsAPI.html";

test("B-035: TableUtils is a catalogued class from its API page: its three drops and any other drop method are WRITE-SCHEMA, every other documented method is a read", () => {
  assert.deepEqual(knownClass("global.TableUtils"), { name: "TableUtils", open: true, tableArg: 0, source: TABLE_UTILS_PAGE, verified: true });
  const page = [
    "drop",
    "dropAndClean",
    "dropTableAndExtensions",
    "getAbsoluteBase",
    "getAllExtensions",
    "getHierarchy",
    "getTables",
    "getTableExtensions",
    "hasExtensions",
    "isBaseClass",
    "isSoloClass",
    "tableExists",
  ];
  // The rows follow the page, with the prefix after the three drops it does not shadow.
  assert.deepEqual(
    CATALOGUE.methods.filter((e) => e.class === "TableUtils").map((e) => e.method),
    [...page.slice(0, 3), "drop*", ...page.slice(3)],
  );
  for (const method of page) {
    const entries = lookupMethod("TableUtils", method);
    assert.equal(entries.length, 1, method);
    const [entry] = entries;
    assert.equal(entry.verified, true, method);
    if (method.startsWith("drop")) {
      assert.deepEqual([entry.id, entry.rule, entry.tableArg, entry.dml], [`TableUtils.${method}`, "WRITE-SCHEMA", 0, false], method);
      assert.match(entry.effect, /^permanently deletes the table.*; no rollback context covers DDL$/, method);
    } else assert.deepEqual([entry.rule, entry.tableArg], [null, undefined], method);
  }
  // A drop method the page does not list fails closed by the prefix, which names no table argument.
  for (const method of ["dropTableAndSequence", "dropColumn", "drop_"]) {
    const [entry] = lookupMethod("TableUtils", method);
    assert.deepEqual(
      [entry.id, entry.rule, entry.tableArg, entry.verified, entry.effect],
      ["TableUtils.drop*", "WRITE-SCHEMA", undefined, false, "permanently deletes the table and its data; no rollback context covers DDL"],
      method,
    );
  }
  // An exact row wins over the prefix of its class, on a typed receiver and on one the analyzer cannot type.
  assert.deepEqual(
    lookupBareMethod("drop").map((e) => e.id),
    ["TableUtils.drop"],
  );
  assert.deepEqual(
    lookupBareMethod("dropColumn").map((e) => e.id),
    ["TableUtils.drop*"],
  );
  // Open (review round 2): a script can replace the class, its prototype or an instance's prototype,
  // so a method no TableUtils row matches is looked up by its name, as before B-035, with no table
  // from the constructor.
  assert.deepEqual(lookupMethod("TableUtils", "deleteMultiple"), []);
  assert.equal(closedClass("TableUtils"), undefined);
  assert.deepEqual(
    effectsOf("new TableUtils('x_acme_tmp').deleteMultiple();")
      .filter((m) => m.entry.rule === "WRITE-BULK")
      .map((m) => [m.entry.id, m.via, m.receiver, m.tables]),
    [
      ["GlideRecord.deleteMultiple", "bare", "TableUtils", [null]],
      ["GlideQuery.deleteMultiple", "bare", "TableUtils", [null]],
    ],
  );
  assert.ok(closedClass("GlideRecord"), "the other catalogued classes stay closed");
});

test("B-035: a drop acts on the table of the method's literal argument, else on the constructor's; anything else is unresolved", () => {
  const dropped = (script) =>
    effectsOf(script)
      .filter((m) => m.entry.rule === "WRITE-SCHEMA")
      .map((m) => [m.entry.id, m.via, m.tables]);
  const tu = (args) => `new TableUtils(${args})`;
  assert.deepEqual(dropped(`${tu("'x_acme_tmp'")}.drop();`), [["TableUtils.drop", "class", ["x_acme_tmp"]]]);
  assert.deepEqual(dropped(`${tu("")}.dropAndClean('x_acme_tmp');`), [["TableUtils.dropAndClean", "class", ["x_acme_tmp"]]]);
  // SCR's p19: both name it; the API page names the method's argument as the table it drops.
  assert.deepEqual(dropped(`var t = 'x_acme_tmp';\n${tu("t")}.dropTableAndExtensions(t);`), [["TableUtils.dropTableAndExtensions", "class", ["x_acme_tmp"]]]);
  assert.deepEqual(dropped(`${tu("'x_acme_a'")}.drop('x_acme_b');`), [["TableUtils.drop", "class", ["x_acme_b"]]]);
  assert.deepEqual(dropped(`var T = TableUtils;\nnew T('x_acme_tmp').drop();`), [["TableUtils.drop", "class", ["x_acme_tmp"]]]);
  assert.deepEqual(dropped("var u = new global.TableUtils('x_acme_tmp');\nu['dro' + 'p']();"), [["TableUtils.drop", "class", ["x_acme_tmp"]]]);
  assert.deepEqual(dropped(`${tu("c ? 'x_acme_a' : 'x_acme_b'")}.drop();`), [["TableUtils.drop", "class", ["x_acme_a", "x_acme_b"]]]);
  // Unresolved: a parameter, no table anywhere, a spread, a name that is no table, a receiver the analyzer cannot type.
  assert.deepEqual(dropped(`function go(t) {\n  ${tu("t")}.dropTableAndExtensions(t);\n}`), [["TableUtils.dropTableAndExtensions", "class", [null]]]);
  assert.deepEqual(dropped(`${tu("")}.drop();`), [["TableUtils.drop", "class", [null]]]);
  assert.deepEqual(dropped(`${tu("'x_acme_tmp'")}.drop(...names);`), [["TableUtils.drop", "class", [null]]]);
  assert.deepEqual(dropped(`${tu("'x_acme tmp'")}.drop();`), [["TableUtils.drop", "class", [null]]]);
  assert.deepEqual(dropped(`function mk(t) {\n  return ${tu("t")};\n}\nmk('x_acme_tmp').drop();`), [["TableUtils.drop", "bare", [null]]]);
  assert.deepEqual(dropped("function mk(t) {\n  return new TableUtils(t);\n}\nmk('x_acme_tmp').drop('x_acme_tmp');"), [
    ["TableUtils.drop", "bare", ["x_acme_tmp"]],
  ]);
  // A drop method the page does not list acts on a table the analyzer does not name.
  assert.deepEqual(dropped(`${tu("'x_acme_tmp'")}.dropColumn('u_note');`), [["TableUtils.drop*", "class", []]]);
  // Reads stay reads.
  assert.deepEqual(dropped(`var t = ${tu("'incident'")}.getTables();\nvar e = ${tu("'incident'")}.tableExists();`), []);
});

// ---------------------------------------------------------------------------------------
// Lookups

test("lookup by class and method follows extends and prefix methods", () => {
  assert.deepEqual(
    lookupMethod("GlideRecordSecure", "deleteRecord").map((e) => e.id),
    ["GlideRecord.deleteRecord"],
  );
  assert.deepEqual(
    lookupMethod("global.GlideAggregate", "updateMultiple").map((e) => e.id),
    ["GlideRecord.updateMultiple"],
  );
  assert.deepEqual(
    lookupMethod("GlideCacheManager", "flushTable").map((e) => e.id),
    ["GlideCacheManager.flush*"],
  );
  assert.deepEqual(lookupMethod("GlideRecord", "query"), []);
  assert.deepEqual(lookupMethod("GlideQuery", "deleteRecord"), []);
  assert.deepEqual(lookupMethod("NoSuchClass", "insert"), []);
});

test("lookup by bare method name returns the entries of every class; a `bare: false` one only for a class the script names", () => {
  assert.deepEqual(
    lookupBareMethod("deleteRecord").map((e) => e.id),
    ["GlideRecord.deleteRecord"],
  );
  assert.deepEqual(
    lookupBareMethod("insert").map((e) => e.id),
    ["GlideRecord.insert", "GlideQuery.insert"],
  );
  assert.deepEqual(
    lookupBareMethod("startFlow")
      .map((e) => e.id)
      .sort(),
    ["Workflow.startFlow", "sn_fd.FlowAPI.startFlow"],
  );
  assert.deepEqual(
    lookupBareMethod("loadUserByEmail").map((e) => e.id),
    ["GlideSession.loadUserBy*"],
  );
  assert.deepEqual(lookupBareMethod("getValue"), []);
  // FIX-063: a name too common for any receiver (`bare: false`) counts only for a class the script names.
  assert.deepEqual(
    lookupBareMethod("set").map((e) => e.id),
    ["GlideUpdateSet.set"],
  );
  assert.deepEqual(
    lookupBareMethod("set", (cls) => cls === "GlideProperties").map((e) => e.id),
    ["GlideProperties.set", "GlideUpdateSet.set"],
  );
});

test("lookup of globals: exact names, prefixes and the global scope prefix", () => {
  assert.deepEqual(
    lookupGlobal("Packages.java.io.File").map((e) => e.id),
    ["Packages.*"],
  );
  assert.deepEqual(
    lookupGlobal("global.GlideEvaluator").map((e) => e.id),
    ["GlideEvaluator"],
  );
  assert.deepEqual(lookupGlobal("GlideEvaluatorX"), []);
  assert.deepEqual(lookupGlobal("sn_ws.RESTMessageV2Builder"), []);
  assert.equal(knownClass("global.GlideRecord")?.name, "GlideRecord");
  assert.equal(knownClass("sn_ws.RESTMessageV2"), undefined);
});

test("table effects: patterns, multiple rules and the safe-write exception", () => {
  const rules = (table) => [...new Set(tableEffects(table).flatMap((e) => e.rules))].sort();
  assert.deepEqual(rules("sys_properties"), ["WRITE-PROPERTY", "WRITE-SECURITY-TABLE"]);
  assert.deepEqual(rules("sys_dictionary_override"), ["WRITE-SCHEMA"]);
  assert.deepEqual(rules("sys_user_preference"), []);
  assert.deepEqual(rules("incident"), []);
  assert.deepEqual(rules("sysauto_script"), ["EXEC-ASYNC-JOB"]);
  assert.deepEqual(tableEffects("sys_user").find((e) => e.table === "sys_user").fields, ["user_password", "locked_out", "active"]);
});

// FIX-096: a table name matches in any letter case and without the spaces around it, as the never
// list compares it. Every entry of the built-in table lists is checked, so a new one is covered too.
const concreteTable = (pattern) => (pattern.endsWith("*") ? `${pattern.slice(0, -1)}x_kg` : pattern);
const mixedCase = (table) => table.replace(/[a-z]+/g, (word) => word[0].toUpperCase() + word.slice(1));
const otherSpellings = (table) => [table.toUpperCase(), mixedCase(table), ` ${table}\n`];

test("the built-in table lists spell their tables in lower case, trimmed", () => {
  const tables = [
    ...CATALOGUE.tables.flatMap((e) => [e.table, ...e.except]),
    ...[...HOT_TABLES.tables, ...HUGE_TABLES, ...SECRET_PATTERNS.credentialTables, ...UPDATE_CAPTURE.tracked].map((e) => e.table),
    ...CODE_TABLES.tables.map((e) => e.table),
  ];
  for (const table of tables) assert.match(table, /^[a-z0-9_]+\*?$/, table);
});

test("table effects: a name in another letter case has every entry of the lower-case name", () => {
  for (const { table: pattern } of [...CATALOGUE.tables, ...CODE_TABLES.tables]) {
    const table = concreteTable(pattern);
    const ids = tableEffects(table).map((e) => e.id);
    assert.ok(ids.length > 0, table);
    for (const name of otherSpellings(table)) {
      assert.deepEqual(
        tableEffects(name).map((e) => e.id),
        ids,
        JSON.stringify(name),
      );
    }
  }
  // An exception lifts an entry, so it holds only for the name as it is spelled; no other table is hit.
  assert.deepEqual(tableEffects("sys_user_preference"), []);
  for (const name of otherSpellings("sys_user_preference")) {
    assert.deepEqual(
      tableEffects(name).map((e) => e.table),
      ["sys_*"],
      JSON.stringify(name),
    );
  }
  for (const name of otherSpellings("incident")) assert.deepEqual(tableEffects(name), [], JSON.stringify(name));
});

test("a very long table name is not read again for each pattern of the table lists", (t) => {
  // The characters read are counted, not the time: a name the size of 256 short ones, of letters or
  // padded with spaces, is read whole a few times, not once per pattern.
  const readers = ["trim", "trimStart", "trimEnd", "toLowerCase", "toUpperCase", "normalize", "replace", "split"];
  let read = 0;
  for (const method of readers) {
    const original = String.prototype[method];
    t.mock.method(String.prototype, method, function (...args) {
      read += this.length;
      return original.apply(this, args);
    });
  }
  const long = 128 * 1024;
  for (const [kind, name] of Object.entries({
    letters: `A${"_A".repeat(long / 2)}`,
    "leading spaces": `${" ".repeat(long)}A_B`,
    "trailing spaces": `A_B${" ".repeat(long)}`,
  })) {
    for (const list of [tableEffects, hotTable, hugeTable, isCredentialTable, updateCapture]) {
      read = 0;
      list(name);
      assert.ok(read >= name.length, `${list.name} does not trim ${kind}`);
      assert.ok(read < 4 * name.length, `${list.name} reads ${kind} ${(read / name.length).toFixed(1)} times`);
    }
  }
});

test("hot, huge and credential tables: a name in another letter case is the same table", () => {
  for (const { table: pattern } of HOT_TABLES.tables) {
    for (const name of otherSpellings(concreteTable(pattern)))
      assert.equal(hotTable(name)?.table, hotTable(concreteTable(pattern)).table, JSON.stringify(name));
  }
  for (const { table: pattern } of HUGE_TABLES) {
    for (const name of otherSpellings(concreteTable(pattern))) assert.equal(hugeTable(name)?.table, pattern, JSON.stringify(name));
  }
  for (const { table: pattern } of SECRET_PATTERNS.credentialTables) {
    for (const name of otherSpellings(concreteTable(pattern))) assert.equal(isCredentialTable(name), true, JSON.stringify(name));
  }
  // The knowledge spells a table in lower case: its parent is found for another spelling too.
  const parents = { u_child: "incident", incident: "Task" };
  assert.equal(hotTable("U_Child", (t) => parents[t])?.table, "task");
  for (const name of otherSpellings("x_kg_item")) {
    assert.deepEqual([hotTable(name), hugeTable(name), isCredentialTable(name)], [undefined, undefined, false], JSON.stringify(name));
  }
});

test("the table map (B-259): named groups give their rule IDs, all tier X; the sys_* catch-all only for a table no named group names", () => {
  const rules = (table, options) => [...new Set(tableEffects(table, options).flatMap((e) => e.rules))].sort();
  const map = {
    // WRITE-SECURITY-TABLE: ACLs, roles, grants, users, properties, credentials.
    sys_security_acl: ["WRITE-SECURITY-TABLE"],
    sys_user_role: ["WRITE-SECURITY-TABLE"],
    sys_user_has_role: ["WRITE-SECURITY-TABLE"],
    sys_user: ["WRITE-SECURITY-TABLE"],
    sys_properties: ["WRITE-PROPERTY", "WRITE-SECURITY-TABLE"],
    sys_auth_profile_basic: ["WRITE-SECURITY-TABLE"],
    oauth_entity: ["WRITE-SECURITY-TABLE"],
    // WRITE-SCHEMA: sys_db_object and sys_dictionary*.
    sys_db_object: ["WRITE-SCHEMA"],
    sys_dictionary: ["WRITE-SCHEMA"],
    // The executors.
    sys_trigger: ["EXEC-ASYNC-JOB"],
    sysauto_script: ["EXEC-ASYNC-JOB"],
    ecc_queue: ["EXEC-REMOTE-MID"],
    ecc_agent: ["EXEC-REMOTE-MID"],
    ecc_agent_property: ["EXEC-REMOTE-MID"],
    // WRITE-CODE by code-tables.json, outside sys_* too.
    sys_script_include: ["WRITE-CODE"],
    sys_script: ["WRITE-CODE"],
    sys_ui_policy_action: ["WRITE-CODE"],
    sys_ui_action: ["WRITE-CODE"],
    sys_choice: ["WRITE-CODE"],
    sp_widget: ["WRITE-CODE"],
    catalog_script_client: ["WRITE-CODE"],
    // Review round 1: without knowledge, the known child tables of a listed code table are listed too.
    sp_header_footer: ["WRITE-CODE"],
    expert_script_client: ["WRITE-CODE"],
    // Every other sys_* table stays X under the catch-all; a W entry (WRITE-UPDATESET) names no group.
    sys_ui_section: ["WRITE-SECURITY-TABLE"],
    sys_update_set: ["WRITE-SECURITY-TABLE", "WRITE-UPDATESET"],
    sys_email: ["SIDE-EMAIL", "WRITE-SECURITY-TABLE"],
    // Not X: data tables and the user's preferences.
    incident: [],
    x_acme_request: [],
    sys_user_preference: [],
    x_acme_ecc_queue_log: [],
  };
  for (const [table, expected] of Object.entries(map)) assert.deepEqual(rules(table), expected, table);
  // FIX-096: a group's and a code table's names match in any letter case, trimmed; an exception only
  // as it is spelled, so another spelling of the user's preferences falls to the catch-all.
  for (const [table, expected] of Object.entries(map)) {
    const other = table === "sys_user_preference" ? ["WRITE-SECURITY-TABLE"] : expected;
    for (const name of otherSpellings(table)) assert.deepEqual(rules(name), other, JSON.stringify(name));
  }
  // Every rule of a named group is tier X: never a lower tier.
  for (const rule of NAMED_GROUP_RULES) assert.equal(DANGEROUS_RULES.find((r) => r.id === rule)?.tier, "X", rule);
  // A table the knowledge gives a script field is a code table, outside sys_* too; it joins a named group's rule.
  const scriptFields = new Set(["x_acme_rule", "sys_security_acl", "sysauto_script"]);
  const hasScriptField = (table) => scriptFields.has(table);
  assert.deepEqual(rules("x_acme_rule", { hasScriptField }), ["WRITE-CODE"]);
  assert.deepEqual(rules("x_acme_request", { hasScriptField }), []);
  assert.deepEqual(rules("sys_security_acl", { hasScriptField }), ["WRITE-CODE", "WRITE-SECURITY-TABLE"]);
  assert.deepEqual(rules("sysauto_script", { hasScriptField }), ["EXEC-ASYNC-JOB", "WRITE-CODE"]);
  assert.equal(codeTableEntry("x_acme_rule", { hasScriptField }).id, "code:knowledge");
  assert.equal(codeTableEntry("sp_widget").id, "code:sp_widget");
  assert.equal(codeTableEntry("x_acme_rule"), undefined);
  // The knowledge spells a table in lower case: its script field is found for another spelling too.
  for (const name of otherSpellings("x_acme_rule")) assert.deepEqual(rules(name, { hasScriptField }), ["WRITE-CODE"], JSON.stringify(name));
  // Fields that could not be read (FIX-255) only add WRITE-CODE: a named group's rule and the sys_* catch-all stay.
  assert.deepEqual(rules("sys_acme_other"), ["WRITE-SECURITY-TABLE"]);
  // So does knowledge that no build could be read of (FIX-318).
  for (const answer of ["unread", { why: "the build is gone" }]) {
    const unread = { hasScriptField: () => answer };
    assert.deepEqual(rules("x_acme_request", unread), ["WRITE-CODE"]);
    assert.deepEqual(rules("sys_security_acl", unread), ["WRITE-CODE", "WRITE-SECURITY-TABLE"]);
    assert.deepEqual(rules("sys_acme_other", unread), ["WRITE-CODE", "WRITE-SECURITY-TABLE"]);
    assert.equal(codeTableEntry("sp_widget", unread).id, "code:sp_widget");
  }
  // A script field found under either spelling outweighs the spelling that could not be read.
  assert.equal(codeTableEntry("X_Acme_Rule", { hasScriptField: (table) => (table === "x_acme_rule" ? true : "unread") }).id, "code:knowledge");
  // The script types are the dictionary's internal_type names; a string is none.
  assert.ok(isScriptType("script") && isScriptType("script_plain") && isScriptType("condition_string"));
  assert.ok(!isScriptType("string") && !isScriptType("html"));
  assert.equal(CODE_TABLES.scriptTypes.length, 9);
});

// ---------------------------------------------------------------------------------------
// Resolving script nodes

test("receivers: catalogued classes by class, others by bare name, plain values never", () => {
  const vias = (script) => effectsOf(script).map((m) => `${m.entry.id}:${m.via}`);
  assert.deepEqual(vias("var gr = new GlideRecord('incident'); gr.get(id); gr.deleteRecord();"), ["GlideRecord.deleteRecord:class"]);
  assert.deepEqual(vias("var gr = new GlideRecord('incident'); gr.query(); gr.getValue('x');"), []);
  assert.deepEqual(vias("var u = new x_acme_app.Util(); u.deleteRecord();"), ["GlideRecord.deleteRecord:bare"]);
  assert.deepEqual(vias("current.update();"), ["GlideRecord.update:bare", "GlideQuery.update:bare"]);
  assert.deepEqual(vias("lookup(id).deleteRecord();"), ["GlideRecord.deleteRecord:bare"]);
  assert.deepEqual(vias("var a = []; a.update(); var o = {}; o.deleteRecord(); 'x'.insert();"), []);
  assert.deepEqual(vias("var gs = { setProperty: function () {} }; gs.setProperty('a', 'b');"), []);
  assert.deepEqual(vias("gs.getProperty('x'); gs.info('y');"), []);
  // FIX-063: GlideProperties.set by its class (the global, an alias, global.); on an untyped value
  // only in a script that names the class (an identifier, a member or a string), where `set` stays
  // GlideUpdateSet.set's too. GlideProperties.get has no effect.
  assert.deepEqual(vias("GlideProperties.set('a', 'b'); GlideProperties.get('a');"), ["GlideProperties.set:class"]);
  assert.deepEqual(vias("var P = global.GlideProperties; P.set('a', 'b');"), ["GlideProperties.set:class"]);
  assert.deepEqual(vias("function f(p) { p.set('a', 'b'); }"), ["GlideUpdateSet.set:bare"]);
  assert.deepEqual(vias("function f(p) { p.set('a', 'b'); } f(GlideProperties);"), ["GlideProperties.set:bare", "GlideUpdateSet.set:bare"]);
  assert.deepEqual(vias("var o = { p: global.GlideProperties }; o.p.set('a', 'b');"), ["GlideProperties.set:bare", "GlideUpdateSet.set:bare"]);
  assert.deepEqual(vias("var n = 'GlideProperties'; function f(p) { p.set('a', 'b'); }"), ["GlideProperties.set:bare", "GlideUpdateSet.set:bare"]);
  // Review round 1: a name spelled in parts the analyzer reads (a `+`, a template) names the class too.
  assert.deepEqual(vias("var n = 'Glide' + 'Properties'; function f(p) { p.set('a', 'b'); }"), ["GlideProperties.set:bare", "GlideUpdateSet.set:bare"]);
  assert.deepEqual(vias("var a = 'Glide'; var n = `${a}Properties`; function f(p) { p.set('a', 'b'); }"), [
    "GlideProperties.set:bare",
    "GlideUpdateSet.set:bare",
  ]);
});

test("receivers: an uncatalogued class with a catalogued method is matched by class only", () => {
  assert.deepEqual(
    effectsOf("new Workflow().startFlow(id, gr, 'insert');").map((m) => m.entry.id),
    ["Workflow.startFlow"],
  );
});

test("receivers: a string-literal computed key is the dotted method; a runtime key is not resolved", () => {
  const ids = (script) => effectsOf(script).map((m) => m.entry.id);
  assert.deepEqual(ids("var gr = new GlideRecord('incident'); gr['deleteRecord']();"), ["GlideRecord.deleteRecord"]);
  assert.deepEqual(ids("var m = 'delete' + 'Record'; var gr = new GlideRecord('incident'); gr[m]();"), ["GlideRecord.deleteRecord"]);
  assert.deepEqual(ids("var gr = new GlideRecord('incident'); gr[pick()]();"), []);
});

test("argument conditions: literals that do not match are skipped, anything else fails closed", () => {
  const ids = (script) => effectsOf(script).map((m) => m.entry.id);
  const gr = "var gr = new GlideRecord('incident'); ";
  assert.deepEqual(ids(`${gr}gr.setWorkflow(true); gr.autoSysFields(true); gr.setForceUpdate(false);`), []);
  assert.deepEqual(ids(`${gr}gr.setWorkflow(false);`), ["GlideRecord.setWorkflow"]);
  assert.deepEqual(ids(`${gr}gr.setWorkflow(flag);`), ["GlideRecord.setWorkflow"]);
  assert.deepEqual(ids(`${gr}gr.setWorkflow();`), ["GlideRecord.setWorkflow"]);
  assert.deepEqual(ids("gs.include('x_acme_app.Util');"), []);
  assert.deepEqual(ids("var n = 'Util'; gs.include(n);"), []);
  assert.deepEqual(ids("gs.include(name);"), ["gs.include"]);
});

test("written tables come from the receiver or the table argument", () => {
  const tables = (script) => Object.fromEntries(effectsOf(script).map((m) => [m.entry.id, m.tables]));
  assert.deepEqual(tables("var t = c ? 'incident' : 'problem'; var gr = new GlideRecord(t); gr.insert();"), {
    "GlideRecord.insert": ["incident", "problem"],
  });
  assert.deepEqual(tables("var gr = new GlideRecord(name); gr.deleteMultiple();"), { "GlideRecord.deleteMultiple": [null] });
  assert.deepEqual(tables("current.update();"), { "GlideRecord.update": [null], "GlideQuery.update": [null] });
  assert.deepEqual(tables("new GlideQuery('sys_user').where('x', 1).update({});"), { "GlideQuery.update": ["sys_user"] });
  assert.deepEqual(tables("gs.setProperty('a', 'b');"), { "gs.setProperty": [] });
  assert.deepEqual(tables("var m = new GlideMultipleUpdate('sys_user_has_role');"), { GlideMultipleUpdate: ["sys_user_has_role"] });
  assert.deepEqual(tables("var C = GlideMultipleUpdate;"), { GlideMultipleUpdate: [null] });
});

test("globals: one match per reference, never on property names or shadowed names", () => {
  const ids = (script) => effectsOf(script).map((m) => m.entry.id);
  assert.deepEqual(ids("var f = new Packages.java.io.File('x');"), ["Packages.*"]);
  assert.deepEqual(ids("global.GlideEvaluator.evaluateString(code);"), ["GlideEvaluator"]);
  assert.deepEqual(ids("var o = { eval: 1 }; o.eval; x.Packages;"), []);
  assert.deepEqual(ids("function run(eval2) { var Packages = {}; return Packages.java; }"), []);
  assert.deepEqual(ids("var r = new sn_ws.RESTMessageV2(); r.execute();"), ["sn_ws.RESTMessageV2", "sn_ws.RESTMessageV2.execute"]);
});

// ---------------------------------------------------------------------------------------
/** The masking's patterns, whose names, values and text forms of a secret the data rules use (B-240). */
const MASKING = JSON.parse(readFileSync(path.join(root, "src", "mask", "masking.json"), "utf8"));

// Data integrity: every entry has a verified flag, ids are unique, rules exist.

function entriesOf(file, data) {
  switch (file) {
    case "glide-api":
      return [...data.classes, ...data.methods, ...data.globals, ...data.tables, ...data.namespaces];
    case "server-globals":
      return [...data.groups, ...data.namespaces];
    case "hot-tables":
      return [...data.tables, ...data.huge];
    case "es-features":
      return [...data.syntax, ...data.reservedWords, ...Object.values(data.targets).flatMap((t) => [...t.missing, ...t.unsupported])];
    case "code-tables":
      return [...data.scriptTypes, ...data.tables];
    case "secret-patterns":
      return [...data.fieldTypes, ...data.credentialTables, ...data.piiFields];
    case "masking":
      // What the analyzer's data rules take from the masking (B-240).
      return [...data.fieldNames, ...data.values, ...data.text];
  }
}

test("every entry of every data file has a verified flag; unverified entries exist", () => {
  let unverified = 0;
  for (const file of [...DATA_FILES, "masking"]) {
    const folder = file === "masking" ? ["mask"] : ["analyzer", "data"];
    const data = JSON.parse(readFileSync(path.join(root, "src", ...folder, `${file}.json`), "utf8"));
    const entries = entriesOf(file, data);
    assert.ok(entries.length > 0, file);
    for (const entry of entries) {
      assert.equal(typeof entry.verified, "boolean", `${file}: ${JSON.stringify(entry)}`);
      if (!entry.verified) unverified++;
    }
  }
  assert.ok(unverified > 0);
  assert.ok(catalogueEntries().some((e) => !e.verified) && catalogueEntries().some((e) => e.verified));
});

test("catalogue integrity: unique ids, known rules, known parent classes", () => {
  const ids = catalogueEntries().map((e) => e.id);
  assert.deepEqual(
    ids.filter((id, i) => ids.indexOf(id) !== i),
    [],
  );
  for (const entry of catalogueEntries()) {
    for (const rule of entry.rules ?? [entry.rule]) {
      assert.ok(rule === null || EFFECT_RULES.includes(rule), `${entry.id}: unknown rule ${rule}`);
    }
    if (entry.kind === "table") assert.ok(entry.rules.length > 0, entry.id);
    if (entry.when) assert.equal(typeof entry.when.arg, "number", entry.id);
  }
  for (const cls of CATALOGUE.classes) if (cls.extends) assert.ok(knownClass(cls.extends), cls.name);
  const named = new Set(catalogueEntries().flatMap((e) => e.rules ?? [e.rule]));
  assert.deepEqual(
    EFFECT_RULES.filter((rule) => !named.has(rule)),
    [],
  );
});

test("the build carries the same data as src/", () => {
  const read = (...parts) => JSON.parse(readFileSync(path.join(root, ...parts), "utf8"));
  for (const file of DATA_FILES) {
    const name = `${file}.json`;
    assert.deepEqual(read("build", "analyzer", "data", name), read("src", "analyzer", "data", name), name);
  }
});

/** The JSON-shaped literals of a bundle by the file each was made from: the bundler heads every one with its path. */
function bundledData(text) {
  const heads = new Map();
  const program = parse(text, {
    ecmaVersion: "latest",
    sourceType: "module",
    onComment: (block, comment, start, end) => {
      const [, file] = /^ build\/analyzer\/data\/(\S+\.json)$/.exec(comment) ?? [];
      if (file) heads.set(file, end);
    },
  });
  const data = new Map();
  for (const [file, end] of heads) {
    const { type, declarations } = program.body.find((node) => node.start > end);
    assert.equal(type, "VariableDeclaration", file);
    const { start, end: stop } = declarations[0].init;
    // Through JSON, as another context's objects have another prototype.
    data.set(file, JSON.parse(vm.runInNewContext(`JSON.stringify(${text.slice(start, stop)})`)));
  }
  return data;
}

// What the packed CLI must find by each file's entries. The files are in no other place of the package, so an answer comes from the bundle.
const ANSWERS = {
  "glide-api": ["SIDE-EVENT", 'gs.eventQueue("x.y", null, "", "");'],
  "server-globals": ["CORR-BR-CONTEXT", "gs.info(current.number);"],
  "hot-tables": ["PERF-HUGE-TABLE", 'var log = new GlideRecord("sys_audit");\nlog.query();'],
  "es-features": ["ES-LEVEL", "var big = 3n;"],
  "secret-patterns": ["DATA-CREDENTIAL-TABLE", 'var cert = new GlideRecord("sys_certificate");\ncert.query();'],
  "code-tables": ["WRITE-CODE", 'var rule = new GlideRecord("sys_script");\nrule.initialize();\nrule.insert();'],
};

test(
  "npm pack ships the analyzer's data in its bundle, the packed CLI answers from each file, and nothing packed names a file left out",
  { skip: !process.env.npm_execpath && "needs npm_execpath (run via npm test)" },
  () => {
    const packed = spawnSync(process.execPath, [process.env.npm_execpath, "pack", "--dry-run", "--json", "--ignore-scripts"], {
      cwd: root,
      encoding: "utf8",
    });
    assert.equal(packed.status, 0, packed.stderr);
    const listed = JSON.parse(packed.stdout)[0].files.map((file) => file.path.replaceAll("\\", "/"));
    // Every file of the folder, not only those this test file reads entries of.
    const files = readdirSync(path.join(root, "src", "analyzer", "data"));
    for (const file of DATA_FILES) assert.ok(files.includes(`${file}.json`), file);

    // Only what is packed, in another folder: a file left out is not there to be read.
    const copy = tempDir("ai4snow-packed-");
    for (const file of listed) cpSync(path.join(root, file), path.join(copy, file));
    const data = bundledData(readFileSync(path.join(copy, "build", "analyzer.js"), "utf8"));
    assert.deepEqual([...data.keys()].sort(), files.sort(), "the bundle holds every data file");
    for (const file of files) {
      assert.deepEqual(data.get(file), JSON.parse(readFileSync(path.join(root, "src", "analyzer", "data", file), "utf8")), file);
    }

    // The bundle itself imports no file system (bundle.test.js), and its data names its own files in comments.
    const naming = [];
    for (const file of listed.filter((name) => /\.m?js$/.test(name) && name !== "build/analyzer.js")) {
      parse(readFileSync(path.join(copy, file), "utf8"), {
        ecmaVersion: "latest",
        sourceType: "module",
        allowHashBang: true,
        onToken: ({ value }) => {
          if (typeof value === "string" && (/analyzer\/data/.test(value) || files.some((name) => value.includes(name)))) naming.push(`${file}: ${value}`);
        },
      });
    }
    assert.deepEqual(naming, [], "no packed module names a data file that is left out");

    assert.deepEqual(Object.keys(ANSWERS), DATA_FILES, "a script for each file");
    for (const [file, [rule, text]] of Object.entries(ANSWERS)) {
      const script = path.join(copy, `${file}.js`);
      writeFileSync(script, `${text}\n`);
      const checked = spawnSync(process.execPath, [path.join(copy, "build", "bin.js"), "check", script], {
        encoding: "utf8",
        env: { ...uninstrumentedEnv(), AI4SNOW_HOME: path.join(copy, "home") },
      });
      assert.match(checked.stdout, /^\s*\{/, `${file}: the packed CLI ended with ${checked.status ?? checked.signal} and no JSON: ${checked.stderr}`);
      const { analysis } = JSON.parse(checked.stdout);
      assert.ok(
        analysis.findings.some((finding) => finding.rule === rule),
        `${file}: the packed CLI gives no ${rule}: ${checked.stdout}`,
      );
    }
  },
);

// ---------------------------------------------------------------------------------------
// Server globals, hot tables, ES features, secret patterns

test("server globals: available names, context names with their rule, scope namespaces", () => {
  assert.equal(serverGlobal("gs")?.available, true);
  assert.equal(serverGlobal("GlideRecord")?.available, true);
  assert.equal(serverGlobal("JSON")?.id, "ecmascript");
  assert.deepEqual([serverGlobal("current")?.available, serverGlobal("current")?.rule], [false, "CORR-BR-CONTEXT"]);
  assert.deepEqual([serverGlobal("g_form")?.available, serverGlobal("GlideAjax")?.rule], [false, "CORR-CLIENT-API"]);
  assert.equal(serverGlobal("myHelper"), undefined);
  assert.equal(scopeNamespace("x_acme_app")?.prefix, "x_");
  assert.equal(scopeNamespace("sn_ws")?.prefix, "sn_");
  assert.equal(scopeNamespace("xml"), undefined);
  const names = SERVER_GLOBALS.groups.flatMap((g) => g.names);
  assert.deepEqual(
    names.filter((n, i) => names.indexOf(n) !== i),
    [],
    "a name belongs to one group",
  );
});

test("every global the catalogue names is a known server global or in a scope namespace", () => {
  for (const entry of CATALOGUE.globals) {
    const root = entry.name.split(".")[0];
    assert.ok(serverGlobal(root) || scopeNamespace(root) || root === "workflow" || root === "setTimeout" || root === "setInterval", entry.name);
  }
});

test("hot tables: direct, prefix and descendant matches with selective keys", () => {
  assert.deepEqual(hotTable("sys_audit")?.selectiveKeys, ["documentkey"]);
  assert.equal(hotTable("cmdb_ci_server")?.table, "cmdb_ci*");
  assert.equal(hotTable("incident"), undefined);
  const parents = { incident: "task", u_child: "incident", loop_a: "loop_b", loop_b: "loop_a" };
  const parentOf = (t) => parents[t];
  assert.equal(hotTable("u_child", parentOf)?.table, "task");
  assert.equal(hotTable("loop_a", parentOf), undefined);
  assert.equal(hotTable("sys_user", parentOf), undefined);
  assert.deepEqual(HOT_TABLES.rangeKeys, ["sys_created_on"]);
});

test("es features: syntax groups, reserved words, missing and unsupported APIs keyed by target", () => {
  const ids = ES_FEATURES.syntax.map((f) => f.id);
  for (const id of ["let-const", "arrow", "template", "optional-chaining", "nullish", "logical-assignment", "bigint"]) {
    assert.ok(ids.includes(id), id);
  }
  assert.equal(isReservedPropertyWord("class", "es5"), true);
  assert.equal(isReservedPropertyWord("delete", "es5"), true);
  assert.equal(isReservedPropertyWord("class", "es2021"), false);
  assert.equal(isReservedPropertyWord("name", "es5"), false);
  const es5 = missingBuiltins("es5").map((a) => a.name);
  for (const name of [
    "Array.from",
    "Object.assign",
    "includes",
    "startsWith",
    "padStart",
    "Object.entries",
    "Object.values",
    "Promise",
    "Map",
    "Set",
    "Symbol",
    "Number.isInteger",
  ]) {
    assert.ok(es5.includes(name), name);
  }
  assert.deepEqual(missingBuiltins("es2021"), []);
  const es2021 = unsupportedFeatures("es2021").map((a) => a.name);
  for (const name of ["await", "yield", "Promise.any", "AggregateError"]) assert.ok(es2021.includes(name), name);
});

test("secret patterns: names, types, credential tables, credential-like values, PII", () => {
  for (const name of [
    "user_password",
    "password",
    "client_secret",
    "api_key",
    "apikey",
    "token",
    "private_key",
    "clientSecret",
    "accessToken",
    "glide.email.password",
    "password2",
    "token_value",
  ]) {
    assert.equal(isSecretFieldName(name), true, name);
  }
  for (const name of ["short_description", "password_needs_reset", "token_type", "passed", "bypass", "keys", "secretary"]) {
    assert.equal(isSecretFieldName(name), false, name);
  }
  assert.equal(isSecretFieldType("password2"), true);
  assert.equal(isSecretFieldType("string"), false);
  assert.equal(isCredentialTable("oauth_entity_profile"), true);
  assert.equal(isCredentialTable("discovery_credentials"), true);
  assert.equal(isCredentialTable("incident"), false);
  assert.equal(secretValueKind("-----BEGIN RSA PRIVATE KEY-----\nabc"), "pem-key");
  assert.equal(secretValueKind("Bearer abc.def"), "bearer");
  assert.equal(secretValueKind("Basic Zm9vOmJhcg=="), "basic");
  assert.equal(secretValueKind("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln"), "jwt");
  assert.equal(secretValueKind("incident.caller_id.name"), undefined);
  assert.equal(secretValueKind("1.2.3"), undefined);
  assert.equal(isPiiField("email"), true);
  assert.equal(isPiiField("u_employee_ssn"), true);
  assert.equal(isPiiField("email_template"), false);
  for (const entry of [...entriesOf("masking", MASKING), ...SECRET_PATTERNS.piiFields]) {
    assert.doesNotThrow(() => new RegExp(entry.pattern, entry.flags), entry.id);
  }
});

test("the indexes of the catalogue give what reading every entry gives, in file order (FIX-138)", () => {
  const { classes, methods, globals } = CATALOGUE;
  const names = new Set(["", "*", "constructor", "__proto__", "toString", "hasOwnProperty"]);
  for (const { method } of methods)
    for (const name of [method, method.replace("*", ""), method.replace("*", "Once"), `${method}X`, method.slice(0, -1)]) names.add(name);
  const extended = new Map(classes.map((c) => [c.name, c.extends]));
  const owners = new Set([...classes.map((c) => c.name), ...methods.map((e) => e.class), "Unknown", "constructor"]);
  // B-035: a prefix entry yields to an entry of its class that names the method itself.
  const exactFirst = (list, name) =>
    list.filter((e) => !e.method.endsWith("*") || !list.some((o) => o.class === e.class && o.method === name && !o.method.endsWith("*")));
  for (const name of names) {
    const covering = methods.filter((e) => matchesPattern(e.method, name));
    assert.deepEqual(
      lookupBareMethod(name),
      exactFirst(
        covering.filter((e) => e.bare),
        name,
      ),
      name,
    );
    assert.deepEqual(
      lookupBareMethod(name, () => true),
      exactFirst(covering, name),
      name,
    );
    for (const owner of owners) {
      const chain = [];
      for (let cls = owner; cls && !chain.includes(cls); cls = extended.get(cls)) chain.push(cls);
      assert.deepEqual(
        lookupMethod(owner, name),
        exactFirst(
          covering.filter((e) => chain.includes(e.class)),
          name,
        ),
        `${owner}.${name}`,
      );
    }
  }
  for (const owner of owners)
    assert.equal(
      hasMethods(owner),
      methods.some((e) => e.class === owner),
      owner,
    );
  const dotted = globals.flatMap(({ name }) => [name, `${name}.x`, `${name}.x.y`, `${name}x`, name.split(".")[0]]);
  for (const name of [...dotted, "", "constructor", "__proto__"]) {
    assert.deepEqual(
      globalsNamed(name),
      globals.filter((e) => e.name === name),
      name,
    );
    const covering = globals.filter((e) => e.name === name || (e.prefix && name.startsWith(`${e.name}.`)));
    assert.deepEqual(lookupGlobal(name), covering, name);
  }
});

test("an effect is answered for its own node, parent, key and walk, whatever was asked before it (FIX-138)", () => {
  const { program } = parseSource(createSource("x.eval; eval; gs.eventQueue('x');"));
  const count = (node, ctx) => effectsAt(node, ctx).length;
  const asked = [];
  const Identifier = (node, ctx) => {
    if (node.name !== "eval") return;
    const { parent, key, scopes, values } = ctx;
    const asProperty = { program, scopes, values, parent: program.body[0].expression, key: "property" };
    const alone = { program, scopes, values };
    // Each answer, then the other way round, then the first again.
    asked.push([key, count(node, { ...alone, parent, key }), count(node, asProperty), count(node, alone), count(node, asProperty)]);
  };
  const CallExpression = (node, ctx) => asked.push(["call", count(node, ctx), count(node.callee, { ...ctx, parent: node, key: "callee" }), count(node, ctx)]);
  const run = () => walk(program, [{ name: "ask", enter: { Identifier, CallExpression } }]);
  run();
  run();
  const once = [
    ["property", 0, 0, 1, 0],
    ["expression", 1, 0, 1, 0],
    ["call", 1, 0, 1],
  ];
  assert.deepEqual(asked, [...once, ...once]);
});
