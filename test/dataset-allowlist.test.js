import { test } from "node:test";
import assert from "node:assert/strict";
import { wrapScript } from "../build/protocol.js";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { DATASETS, datasetsFor, redactRows } from "../build/knowledge/extract.js";
import { currentBuild, STORED_RULES, writeKnowledge } from "../build/knowledge/store.js";
import { dataDir, testEnv } from "./support/cli.mjs";
import { plausible } from "./support/knowledge.mjs";
import { isSecretFieldName } from "../build/analyzer/api.js";
import { GOLDEN_NONCE, discoveryScripts, programsOf, walkOwn as walk } from "./support/server-scripts.mjs";

// Discovery reads metadata only, never business records (DESIGN-REVIEW S6). A new
// table here needs a review that it holds no record data.
const ALLOWED_TABLES = new Set([
  "sys_scope",
  "sys_db_object",
  "sys_dictionary",
  "sys_dictionary_override",
  "sys_choice",
  "sys_script_include",
  "sys_script",
  "sys_script_client",
  "sys_ui_action",
  "sys_ws_definition",
  "sys_hub_flow",
  "sys_relationship",
  "v_plugin",
  // B-606: flow triggers, REST resources and messages, database views, remote table
  // definitions. Configuration only; script bodies are never read (OD-10).
  "sys_hub_trigger_instance",
  "sys_ws_operation",
  "sys_rest_message",
  "sys_rest_message_fn",
  "sys_db_view",
  "sys_db_view_table",
  "sys_script_vtable",
  // B-611: the domains of a domain-separated instance (names and hierarchy; configuration only).
  "sys_domain",
  // B-636, reviewed by hand: UI policies and their actions, data policies and their rules, ACLs.
  // Configuration only; the columns are pinned below (no condition, script, message or role).
  "sys_ui_policy",
  "sys_ui_policy_action",
  "sys_data_policy2",
  "sys_data_policy_rule",
  "sys_security_acl",
  // The wrapper's capture context (B-217): one row of each by sys_id, names only.
  "sys_update_set",
]);

const TABLE_APIS = new Set(["GlideRecord", "GlideRecordSecure", "GlideAggregate", "GlideQuery", "GlideMultipleUpdate", "GlideMultipleDelete"]);

/**
 * The tables a script opens with a Glide table API. A table name must be a string
 * literal or a variable initialised with one; anything else is reported as dynamic.
 */
function tablesOf(script, wrap = (body) => wrapScript(body, GOLDEN_NONCE)) {
  const program = programsOf(wrap(script));
  // name -> its string literal; null when it is declared twice, reassigned or not a literal.
  const strings = new Map();
  const bind = (name, value) => strings.set(name, strings.has(name) ? null : value);
  walk(program, (node) => {
    if (node.type === "VariableDeclarator") {
      bind(node.id.name, node.init?.type === "Literal" && typeof node.init.value === "string" ? node.init.value : null);
    } else if (node.type === "AssignmentExpression" && node.left.type === "Identifier") {
      strings.set(node.left.name, null);
    }
  });
  const tables = new Set();
  walk(program, (node) => {
    if ((node.type !== "NewExpression" && node.type !== "CallExpression") || node.callee.type !== "Identifier" || !TABLE_APIS.has(node.callee.name)) return;
    const [arg] = node.arguments;
    if (arg?.type === "Literal" && typeof arg.value === "string") tables.add(arg.value);
    else if (arg?.type === "Identifier" && typeof strings.get(arg.name) === "string") tables.add(strings.get(arg.name));
    else tables.add(`<dynamic ${node.callee.name} argument>`);
  });
  return tables;
}

function unlisted(scripts) {
  return Object.entries(scripts).flatMap(([name, script]) =>
    [...tablesOf(script)].filter((table) => !ALLOWED_TABLES.has(table)).map((table) => `${name}: ${table}`),
  );
}

test("discovery scripts query only allow-listed metadata tables", () => {
  assert.deepEqual(unlisted(discoveryScripts()), []);
  // The A4S table helpers are skipped above: discovery never calls them, and its wrapper asserts no schema.
  for (const [name, script] of Object.entries(discoveryScripts())) assert.doesNotMatch(script, /A4S\.(table|count|assertSchema)\(/, name);
  for (const [name, script] of Object.entries(discoveryScripts())) assert.doesNotMatch(wrapScript(script, GOLDEN_NONCE), /"schema":/, name);
});

test("the extraction sees each dataset's table in its page scripts", () => {
  const scripts = discoveryScripts();
  assert.deepEqual([...tablesOf("")], ["sys_update_set", "sys_scope"], "the wrapper reads its capture context");
  const own = (script) => [...tablesOf(script, (body) => `(function () {${body}\n})();`)];
  assert.deepEqual(own(scripts.instance), ["sys_dictionary"], "the instance info reads properties and counts the dictionary");
  for (const spec of DATASETS) {
    assert.deepEqual(own(scripts[`page-${spec.file}`]), [spec.table], spec.file);
    assert.deepEqual(own(scripts[`page-${spec.file}-next`]), [spec.table], `${spec.file} next page`);
  }
});

test("an unlisted or dynamic table in a discovery script fails the allow-list", () => {
  const added = { file: "incidents", table: "incident", query: "", fields: ["sys_id", "number"], order: ["number"], pageSize: 100 };
  assert.deepEqual(unlisted(discoveryScripts([added])), ["page-incidents: incident", "page-incidents-next: incident"]);
  assert.deepEqual(unlisted({ dynamic: "var t = 'sys_' + 'user'; var gr = new GlideRecord(t); gr.query();" }), ["dynamic: <dynamic GlideRecord argument>"]);
  assert.deepEqual(unlisted({ reassigned: "var T = 'sys_scope'; T = 'sys_user'; var gr = new GlideRecord(T);" }), [
    "reassigned: <dynamic GlideRecord argument>",
  ]);
  assert.deepEqual(unlisted({ literal: "var ga = new GlideAggregate('sys_user'); ga.query();" }), ["literal: sys_user"]);
});

// Fields that hold script bodies or markup: none is read until the iteration-1 decision panel
// decides which code is fetched (OD-17).
const BODY_FIELDS = new Set([
  "script",
  "operation_script",
  "client_script",
  "processing_script",
  "condition_script",
  "script_true",
  "script_false",
  "server_script",
  "html",
  "template",
  "css",
  "content",
  "payload",
  "xml",
  "trigger_outputs",
]);

test("no dataset reads a script body or a secret field, and every condition and endpoint is masked before it is stored", () => {
  for (const spec of DATASETS) {
    assert.deepEqual(
      spec.fields.filter((field) => BODY_FIELDS.has(field)),
      [],
      spec.file,
    );
    // OD-17: password2 and other encrypted values are never read.
    assert.deepEqual(
      spec.fields.filter((field) => isSecretFieldName(field) || /password|encrypted/.test(field)),
      [],
      spec.file,
    );
    for (const field of spec.fields.filter((name) => /(^|_)(condition|qual|clause)$/.test(name) && name !== "dynamic_ref_qual")) {
      assert.match(spec.kinds[field] ?? "", /^(query|text)$/, `${spec.file}.${field} is masked`);
    }
    for (const field of spec.fields.filter((name) => /endpoint/.test(name))) {
      assert.equal(spec.kinds[field], "url", `${spec.file}.${field} has its credentials masked (outbound URLs)`);
    }
  }
  for (const [name, script] of Object.entries(discoveryScripts())) assert.doesNotMatch(script, /getDecryptedValue|password2/, name);
});

test("UI policies, data policies and ACLs are read by name, target and flag only (B-636)", () => {
  // Reviewed by hand, column by column. A condition, script, message or role column needs its own review (B-627).
  const reviewed = {
    sys_ui_policy: ["sys_id", "table", "short_description", "active", "global", "on_load", "reverse_if_false", "run_scripts", "order", "sys_scope"],
    sys_ui_policy_action: ["sys_id", "ui_policy", "table", "field", "visible", "mandatory", "disabled"],
    sys_data_policy2: ["sys_id", "model_table", "short_description", "active", "enforce_ui", "sys_scope"],
    sys_data_policy_rule: ["sys_id", "sys_data_policy", "table", "field", "mandatory", "disabled"],
    sys_security_acl: ["sys_id", "name", "operation", "type", "active", "admin_overrides", "sys_scope"],
  };
  for (const [table, fields] of Object.entries(reviewed)) {
    const spec = DATASETS.find((d) => d.table === table);
    assert.deepEqual(spec?.fields, fields, table);
    assert.equal(spec.optional, true, `${table}: an instance without it only warns`);
    // The only free text of the five, stored masked.
    const free = Object.entries(spec.kinds).filter(([, kind]) => !PLAIN_KINDS.has(kind));
    assert.deepEqual(free, fields.includes("short_description") ? [["short_description", "text"]] : [], table);
  }
});

// --- every column says what it holds (B-240) ------------------------------------------------------

/** Kinds of a value that is no free text: only a credential by its own shape is masked there. */
const PLAIN_KINDS = new Set(["id", "name", "flag", "number", "date"]);
const KINDS = new Set([...PLAIN_KINDS, "text", "query", "url", "code", "trigger", "omit"]);

/** Every dataset a discover can read: plain, and of a domain-separated instance with and without its domain names. */
const everySpec = () => [
  ...DATASETS,
  ...datasetsFor({ domainSeparated: true, sessionDomain: "global" }),
  ...datasetsFor({ domainSeparated: true }, DATASETS, { scope: "all", names: true }),
];

/** The columns of `specs` that declare no kind, or one that does not exist, and the kinds of fields that are not read. */
const undeclared = (specs) =>
  specs.flatMap((spec) => [
    ...spec.fields.filter((field) => !KINDS.has(spec.kinds[field])).map((field) => `${spec.file}.${field}`),
    ...Object.keys(spec.kinds)
      .filter((field) => !spec.fields.includes(field))
      .map((field) => `${spec.file}.${field} is not read`),
  ]);

test("B-240 AC3: every column a discover reads declares what it holds; one that does not fails here, and is masked as free text", () => {
  assert.deepEqual(undeclared(everySpec()), []);
  const spec = DATASETS.find((d) => d.file === "scopes");
  const added = { ...spec, fields: [...spec.fields, "u_notes"] };
  assert.deepEqual(undeclared([added]), ["scopes.u_notes"]);
  const row = [...spec.fields.map(() => ""), "password=Zq7-abc-1234"];
  assert.equal(redactRows(added, [row])[0].at(-1), "password=[REDACTED:secret]");
});

test("B-240 AC3: every column of every stored file declares what it holds, and default values are free text", async () => {
  const env = testEnv();
  const info = {
    instanceName: "dev1",
    build: "glide-test",
    war: "",
    timeZone: "UTC",
    dateFormat: "",
    timeFormat: "",
    domainSeparated: true,
    sessionDomain: "global",
  };
  const datasets = Object.fromEntries(datasetsFor(info).map((spec) => [spec.file, []]));
  writeKnowledge("dev", "dev1.service-now.com", plausible({ info, warnings: [], datasets }), 1, dataDir(env));
  const { dir } = currentBuild("dev", dataDir(env));
  const stored = readdirSync(dir).filter((name) => name.endsWith(".tsv"));
  assert.equal(stored.length, DATASETS.length + 2, "the datasets, the relations and the domains");
  for (const name of stored) {
    const file = name.slice(0, -".tsv".length);
    const columns = readFileSync(path.join(dir, name), "utf8").split("\n")[0].split("\t");
    for (const column of columns) assert.ok(KINDS.has(STORED_RULES[file]?.[column]), `${file}.${column} declares no kind (STORED_RULES)`);
    const extra = Object.keys(STORED_RULES[file]).filter((column) => !columns.includes(column) && column !== "endpoint_host");
    assert.deepEqual(extra, [], `${file}: kinds of columns that are not stored`);
  }
  assert.equal(STORED_RULES.overrides.default_value, "text");
  assert.equal(DATASETS.find((d) => d.file === "overrides").kinds.default_value, "text");
});
