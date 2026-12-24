// B-949: the kind of a record write is that of the complete record it leaves or removes, and what is not known is never a kind
// that is open. The completeness test maps every table the analyzer's data names exactly once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { kindOf, kindsOf, validateKinds } from "../../build/kinds/index.js";
import { matchesNeverPattern, NEVER_LIST } from "../../build/never/index.js";
import { KIND_NAMES } from "../../build/story/types.js";
import { fake } from "./fakes/kinds.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (file) => JSON.parse(readFileSync(path.join(root, file), "utf8"));
const data = () => read("src/story/data/kinds.v1.json");

const APP = "a".repeat(32);
const OTHER = "b".repeat(32);
const ID = "c".repeat(32);
const OWN = "x_acme_story_item";
const TEMPLATE = "function onCondition() {\n\n}";

const f = (type, byDefault = null) => ({ type, default: byDefault });
const strings = (...names) => Object.fromEntries(names.map((name) => [name, f("string")]));
const POLICY = {
  ...strings("short_description", "table", "order"),
  active: f("boolean", "true"),
  run_scripts: f("boolean", "false"),
  conditions: f("conditions"),
  script_true: f("script_plain", TEMPLATE),
  script_false: f("script_plain", TEMPLATE),
};
const facts = (fields, more = {}) => ({ source: "live", frame: { application: APP, scope: "x_acme_story" }, application: APP, fields, ...more });
const own = { table: { application: APP, parents: [] } };
const about = { about: { table: OWN, application: APP } };
const insert = (table, values) => ({ op: "insert", table, ref: "r1", values });
const update = (table, values) => ({ op: "update", table, target: { sysId: ID }, values });
const remove = (table) => ({ op: "remove", table, target: { sysId: ID } });
const live = (more = {}) => ({
  live: {
    atDefault: { conditions: true, script_true: true, script_false: true, ...more.atDefault },
    on: { run_scripts: false, ...more.on },
    javascript: more.javascript ?? false,
  },
});
const kind = (op, given) => kindOf(op, given).kind;
const DATA_FIELDS = { ...strings("short_description", "filter"), count: f("integer"), hook: f("script"), query: f("conditions") };
const dataKind = (values, given = facts(DATA_FIELDS, own)) => kind(insert(OWN, values), given);
const policy = (values) => insert("sys_ui_policy", { table: OWN, short_description: "s", ...values });

test("AC 1: choices, documentation and a UI policy without script are config", () => {
  const choice = insert("sys_choice", { name: OWN, element: "state", value: "1", label: "New" });
  const v = kindOf(choice, facts(strings("name", "element", "value", "label"), about));
  assert.deepEqual([v.kind, v.stage, v.reversibility], ["config", "v1", "R2"]);
  assert.equal(kind(insert("sys_documentation", { name: OWN, label: "L" }), facts(strings("name", "label"), about)), "config");
  assert.equal(kind(policy({}), facts(POLICY, about)), "config");
  assert.equal(
    kind(policy({ run_scripts: false, script_true: TEMPLATE, script_false: "" }), facts(POLICY, about)),
    "code",
    "empty is not this field's default",
  );
  assert.equal(kind(policy({ run_scripts: false, script_true: TEMPLATE }), facts(POLICY, about)), "config", "PF-40: the template default");
  for (const on of [true, "true", 1, "1", "yes", " false", null, "", { ref: "a" }])
    assert.equal(kind(policy({ run_scripts: on }), facts(POLICY, about)), "code", String(on));
  assert.equal(kind(policy({ script_true: "g_form.x()" }), facts(POLICY, about)), "code");
  assert.equal(kind(policy({}), facts({ ...POLICY, run_scripts: f("boolean", "true") }, about)), "code", "a flag on by default");
  assert.deepEqual(kindOf("sys_ui_section"), { kind: "unknown", stage: "off", reversibility: null, reason: "outside-v1" });
  for (const table of ["sys_ui_element", "sys_ui_list", "sys_ui_list_element", "sys_ui_related_list"]) assert.equal(kindOf(table).reason, "outside-v1", table);
  assert.equal(kind("sys_security_acl"), "security-config");
  assert.equal(kind("sys_user_has_role"), "never");
});

test("AC 2: javascript: in a value or a query term, unknown types, knowledge in a frame, another application's record", () => {
  assert.equal(dataKind({ short_description: "plain" }), "data");
  const v = kindOf(insert(OWN, { short_description: "plain" }), facts(DATA_FIELDS, own));
  assert.deepEqual([v.stage, v.reversibility], ["v1", "R2"]);
  for (const value of [
    " JavaScript:gs.getUser()",
    "\t\n\u00a0JAVASCRIPT:x",
    "\u200bjavascript:x",
    "java\nscript :x",
    "\uff4aavascript\uff1ax",
    "active=true^assigned_to=javascript:x",
    "active=true^ORassigned_to=javascript:x",
    "a=1^NQb=JavaScript:x",
    "a=1^b= javascript:x",
    "a=1^b=javascript%3Ax",
    "javascript&#58;x",
  ])
    assert.equal(dataKind({ filter: value }), "code", JSON.stringify(value));
  assert.equal(dataKind({ filter: "a javascript developer" }), "data");
  assert.equal(dataKind({ short_description: "s" }, facts({ ...DATA_FIELDS, owner: f("string", "javascript:x") }, own)), "code", "an untouched default");
  assert.equal(dataKind({ short_description: "s" }, facts({ ...DATA_FIELDS, hook: f("script", "javascript:x") }, own)), "code");
  assert.equal(dataKind({ hook: "x" }), "code");
  assert.equal(dataKind({ query: "a=1" }), "code", "conditions fields are read as script until B-140");

  assert.equal(dataKind({ short_description: "s" }, facts({ ...DATA_FIELDS, odd: f("no_such_type") }, own)), "unknown");
  for (const type of ["constructor", "__proto__", "", " string", "html", "template_value"])
    assert.equal(dataKind({ short_description: "s" }, facts({ ...DATA_FIELDS, odd: f(type) }, own)), "unknown", type);
  assert.equal(dataKind({ short_description: "s" }, facts(DATA_FIELDS, { ...own, source: "knowledge" })), "unknown");
  assert.equal(kind(policy({}), facts(POLICY, { ...about, source: "knowledge" })), "unknown");

  assert.equal(dataKind({ short_description: "s" }, facts(DATA_FIELDS, { ...own, application: OTHER })), "baseline");
  assert.equal(dataKind({ short_description: "s" }, facts(DATA_FIELDS, { table: { application: OTHER, parents: [] } })), "baseline");
  assert.equal(kind(policy({}), facts(POLICY, { ...about, application: "global" })), "baseline");
  assert.equal(kind(policy({}), facts(POLICY, { about: { table: OWN, application: OTHER } })), "baseline");
  assert.equal(kind(policy({ table: "incident" }), facts(POLICY, { about: { table: "incident", application: APP } })), "baseline");
});

test("AC 3: an update is the complete record it leaves, a remove the record it removes", () => {
  const op = update("sys_ui_policy", { short_description: "s" });
  const at = (states) => facts(POLICY, { ...about, ...live(states) });
  assert.equal(kind(op, at({})), "config");
  assert.equal(kind(op, at({ atDefault: { script_true: false } })), "code");
  assert.equal(kind(op, at({ on: { run_scripts: true } })), "code");
  assert.equal(kind(op, at({ javascript: true })), "code");
  assert.equal(kind(op, facts(POLICY, about)), "unknown");
  assert.equal(kind(remove("sys_ui_policy"), at({})), "config");
  assert.equal(kind(remove("sys_ui_policy"), at({ atDefault: { script_false: false } })), "code");
  assert.equal(kind(remove("sys_ui_policy"), facts(POLICY, about)), "unknown");
  // The operation's own values replace the live ones they set, and no others.
  assert.equal(kind(update("sys_ui_policy", { run_scripts: false }), at({ on: { run_scripts: true } })), "config");
  assert.equal(kind(update("sys_ui_policy", { run_scripts: false }), at({ on: { run_scripts: true }, atDefault: { script_true: false } })), "code");
  for (const [group, name] of [
    ["atDefault", "script_true"],
    ["atDefault", "conditions"],
    ["on", "run_scripts"],
  ]) {
    const given = at({});
    delete given.live[group][name];
    assert.equal(kind(op, given), "unknown", `no state of ${name}`);
  }
  for (const states of [null, [], {}, { atDefault: {}, on: {} }, { atDefault: { script_true: "true" }, on: {}, javascript: false }])
    assert.equal(kind(op, facts(POLICY, { ...about, live: states })), "unknown");
  assert.equal(kind(update(OWN, { short_description: "s" }), facts(strings("short_description"), own)), "unknown", "in a frame every target is read");
});

test("outside a frame the kind is the table's, and a table that may hold script needs its live states", () => {
  const plain = { source: "knowledge", frame: null, fields: strings("short_description"), ...own };
  assert.equal(kind(insert(OWN, { short_description: "s" }), plain), "data");
  assert.equal(kind(update(OWN, { short_description: "s" }), plain), "data");
  assert.equal(kind(insert("acme_thing", { short_description: "s" }), { ...plain, table: { application: APP, parents: [] } }), "unknown");
  const knowledge = { source: "knowledge", frame: null, fields: POLICY };
  assert.equal(kind(policy({}), knowledge), "config");
  assert.equal(kind(update("sys_ui_policy", { short_description: "s" }), knowledge), "unknown");
  assert.equal(kind(remove("sys_ui_policy"), knowledge), "unknown");
  assert.equal(kind(update(OWN, { short_description: "s" }), { ...plain, fields: DATA_FIELDS }), "unknown");
});

test("the never list comes first, whatever the spelling, the operation or the facts", () => {
  for (const table of ["sys_user_has_role", " SYS_USER_HAS_ROLE ", "Sys_Update_Set"]) assert.equal(kind(table), "never", table);
  assert.equal(kind(remove("sys_user_has_role")), "never");
  assert.equal(kind(insert(OWN, { short_description: "s" }), facts(DATA_FIELDS, { table: { application: APP, parents: ["sys_user_has_role"] } })), "never");
  assert.equal(kind(insert(OWN, { pin: "x" }), facts({ ...DATA_FIELDS, pin: f("Password2") }, own)), "never");
  const fieldRow = NEVER_LIST.rows.flatMap((row) => row.match).find((m) => "tables" in m && m.fields && m.tables.includes("sys_db_object"));
  if (fieldRow) assert.equal(kind(update("sys_db_object", { [fieldRow.fields[0]]: "x" })), "never");
});

test("odd input is never an open kind", () => {
  const good = facts(DATA_FIELDS, own);
  const tables = [
    "constructor",
    "__proto__",
    "prototype",
    "toString",
    "hasOwnProperty",
    "",
    " ",
    "x acme",
    "SYS_CHOICE",
    " sys_choice",
    "sys_choice ",
    "sys_choice\n",
  ];
  for (const table of [...tables, null, undefined, 1, true, {}, [], ["sys_choice"], [OWN], { toString: () => OWN }]) {
    assert.ok(["unknown", "never"].includes(kind(table, good)), JSON.stringify(table));
    assert.ok(["unknown", "never"].includes(kind(insert(table, { short_description: "s" }), good)), JSON.stringify(table));
  }
  assert.equal(kind(insert("constructor", { short_description: "s" }), facts(DATA_FIELDS)), "unknown");
  const bad = [
    [],
    [insert(OWN, { short_description: "s" })],
    { ...insert(OWN, { short_description: "s" }), op: "INSERT" },
    { ...insert(OWN, {}), values: [] },
    insert(OWN, {}),
    { op: "insert", table: OWN },
    { ...remove(OWN), values: { short_description: "s" } },
    Object.create(insert(OWN, { short_description: "s" })),
    insert(OWN, { constructor: "s" }),
    insert(OWN, { Short_Description: "s" }),
    insert(OWN, { "short_description ": "s" }),
    insert(OWN, JSON.parse('{"__proto__": "s"}')),
    insert(OWN, { no_such_field: "s" }),
    insert(OWN, { sys_created_by: "s" }),
    insert(OWN, { sys_id: ID }),
    insert(OWN, { sys_scope: "x_acme_story" }),
    ...[["s"], {}, { ref: 1 }, { ref: "a", more: 1 }, undefined, Number.NaN, () => 1].map((value) => insert(OWN, { short_description: value })),
  ];
  bad.forEach((op, i) => assert.equal(kind(op, good), "unknown", `operation ${i}`));
  const op = insert(OWN, { short_description: "s" });
  const { source: _s, ...noSource } = good;
  const { frame: _f, ...noFrame } = good;
  const { application: _a, ...noApplication } = good;
  const odd = [
    undefined,
    null,
    [],
    "live",
    noSource,
    noFrame,
    noApplication,
    { ...good, source: "Live" },
    { ...good, frame: { application: "global", scope: "global" } },
    { ...good, frame: { application: APP, scope: "global" } },
    { ...good, frame: { application: APP } },
    { ...good, application: "" },
    { ...good, application: [APP] },
    { ...good, table: undefined },
    { ...good, table: { application: APP } },
    { ...good, table: { application: APP, parents: "sys_metadata" } },
    { ...good, table: { application: APP, parents: ["sys_metadata"] } },
    { ...good, table: { application: APP, parents: ["sys_choice"] } },
    { ...good, table: { parents: [] } },
    { ...good, fields: {} },
    { ...good, fields: [] },
    { ...good, fields: { short_description: "string" } },
    { ...good, fields: { short_description: { type: "string" } } },
    { ...good, fields: { short_description: { type: ["string"], default: null } } },
    { ...good, live: [] },
  ];
  odd.forEach((given, i) => assert.equal(kind(op, given), "unknown", `facts ${i}`));
  const scoped = facts({ ...DATA_FIELDS, sys_scope: f("reference") }, own);
  assert.equal(kind(insert(OWN, { sys_scope: OTHER }), scoped), "baseline");
  assert.equal(kind(insert(OWN, { sys_scope: APP }), scoped), "data");
  assert.equal(kind(insert(OWN, { sys_scope: APP }), good), "unknown", "sys_scope has no type here");
  for (const table of ["sys_choice", "sys_properties", "sys_script", "sys_atf_test", OWN, "sys_no_such_table"])
    assert.equal(kind(table), "unknown", `the bare table ${table}`);
});

test("the table a record is about must be the one it names, and the application's own", () => {
  const fields = strings("name", "label");
  const choice = (name) => insert("sys_choice", { ...(name === undefined ? {} : { name }), label: "L" });
  assert.equal(kind(choice(OWN), facts(fields)), "unknown");
  assert.equal(kind(choice("incident"), facts(fields, about)), "unknown");
  assert.equal(kind(choice(undefined), facts(fields, about)), "unknown");
  assert.equal(kind(choice({ ref: "r2" }), facts(fields, about)), "unknown");
  for (const table of ["sys_user_has_role", "sys_user", "task"])
    assert.equal(kind(choice(table), facts(fields, { about: { table, application: APP } })), "baseline", table);
});

test("a property is config only under the application's prefix, of a plain type, and no security setting", () => {
  const fields = { ...strings("name", "value", "type", "description", "read_roles", "write_roles"), is_private: f("boolean", "false") };
  const property = (values, more) =>
    kind(insert("sys_properties", { name: "x_acme_story.case.default_category", value: "v", type: "string", ...values }), facts(fields, more));
  assert.equal(property({}), "config");
  assert.equal(property({ is_private: false }), "config");
  assert.equal(property({ name: "glide.ui.x" }), "baseline");
  assert.equal(property({ name: "x_acme_story_two.case.x" }), "baseline");
  for (const name of ["X_acme_story.a", "x_acme_story.a ", "x_acme_story.", "", null, { ref: "r" }]) assert.equal(property({ name }), "unknown", String(name));
  assert.equal(property({ name: "x_acme_story.login.max" }), "security-config");
  assert.equal(property({ is_private: true }), "security-config");
  assert.equal(property({ read_roles: "x" }), "security-config");
  assert.equal(property({ type: "password2" }), "never");
  assert.equal(property({ type: "String" }), "unknown");
  assert.equal(property({ value: "javascript:x" }), "code");
  const change = (was, values = { value: "w" }) =>
    kind(update("sys_properties", values), facts(fields, { live: { atDefault: {}, on: {}, javascript: false, ...(was && { property: was }) } }));
  const was = { name: "x_acme_story.case.x", type: "string", restricted: false };
  assert.equal(change(was), "config");
  assert.equal(change(undefined), "unknown");
  assert.equal(change({ ...was, restricted: true }), "security-config");
  assert.equal(change({ ...was, name: "glide.x" }, { name: "x_acme_story.case.x" }), "baseline", "a rename does not take a platform property in");
});

test("the s2 kinds: a rule without script, a notification left inactive, an additive column", () => {
  const RULE = { ...strings("name", "collection"), advanced: f("boolean", "false"), script: f("script", "x"), condition: f("string") };
  const rule = (values, fields = RULE) => kind(insert("sys_script", { name: "n", collection: OWN, ...values }), facts(fields, about));
  assert.equal(rule({}), "logic");
  assert.equal(rule({ advanced: true }), "code");
  assert.equal(rule({ condition: "current.x" }), "code");
  const { advanced: _a, ...partial } = RULE;
  assert.equal(rule({}, partial), "unknown", "a read without the flag is no complete read");

  const MAIL = { ...strings("name", "collection", "advanced_condition", "message", "message_html", "message_text"), active: f("boolean", "true") };
  const mail = (values) => kind(insert("sysevent_email_action", { name: "n", collection: OWN, ...values }), facts(MAIL, about));
  assert.equal(mail({ active: false }), "logic");
  assert.equal(mail({}), "executors");
  assert.equal(mail({ active: true }), "executors");

  const COLUMN = strings("name", "element", "column_label", "internal_type", "max_length", "reference", "default_value", "read_only");
  const column = (values, given = facts(COLUMN, about)) =>
    kind(insert("sys_dictionary", { name: OWN, element: "u_size", internal_type: "string", ...values }), given);
  assert.equal(column({}), "schema:add-field");
  for (const values of [
    { default_value: "x" },
    { internal_type: "script" },
    { internal_type: "collection" },
    { element: null },
    { element: "" },
    { element: "sys_x" },
  ])
    assert.equal(column(values), "schema", JSON.stringify(values));
  assert.equal(column({}, facts(COLUMN, { about: { table: OWN, application: OTHER } })), "baseline");
  assert.equal(column({}, null), "schema");
  assert.equal(kind(update("sys_dictionary", { column_label: "L" })), "schema");
  assert.equal(kind(remove("sys_dictionary")), "schema");
});

const PROPERTY = {
  ...strings("name", "value", "type", "description", "suffix", "choices", "read_roles", "write_roles"),
  is_private: f("boolean", "false"),
  ignore_cache: f("boolean", "false"),
};
const newProperty = (values) => insert("sys_properties", { name: "x_acme_story.case.x", type: "string", value: "v", ...values });
const propertyKind = (values, fields = PROPERTY) => kind(newProperty(values), facts(fields));

test("a property's live type counts beside the one an update sets", () => {
  const change = (type, values) =>
    kind(
      update("sys_properties", values),
      facts(PROPERTY, { live: { atDefault: {}, on: {}, javascript: false, property: { name: "x_acme_story.case.x", type, restricted: false } } }),
    );
  assert.equal(change("string", { type: "integer" }), "config");
  for (const type of ["password2", " Password2 "]) {
    assert.equal(change(type, { type: "string" }), "never", type);
    assert.equal(change(type, { value: "v" }), "never", type);
  }
  for (const type of ["no_such_type", "String", ""]) assert.equal(change(type, { type: "string" }), "unknown", type);
  assert.equal(change("string", { type: "no_such_type" }), "unknown");
  assert.equal(change("string", { type: "password2" }), "never");
});

test("a property sets the listed fields only", () => {
  assert.equal(propertyKind({ description: "d", choices: "a,b", is_private: false }), "config");
  for (const values of [{ suffix: "login.auth" }, { suffix: "x" }, { suffix: "" }, { ignore_cache: true }])
    assert.equal(propertyKind(values), "unknown", JSON.stringify(values));
});

test("an insert takes the defaults of a property's restriction fields and type, and facts without them are not complete", () => {
  for (const [name, byDefault] of [
    ["read_roles", "admin"],
    ["write_roles", "admin"],
    ["is_private", "true"],
  ]) {
    const fields = { ...PROPERTY, [name]: f("string", byDefault) };
    assert.equal(propertyKind({}, fields), "security-config", name);
    assert.equal(propertyKind({ [name]: null }, fields), "config", `${name} is set to nothing`);
    const { [name]: _, ...partial } = PROPERTY;
    assert.equal(propertyKind({}, partial), "unknown", `no ${name}`);
  }
  const typeless = insert("sys_properties", { name: "x_acme_story.case.x", value: "v" });
  assert.equal(kind(typeless, facts({ ...PROPERTY, type: f("string", "string") })), "config");
  assert.equal(kind(typeless, facts(PROPERTY)), "unknown");
  assert.equal(kind(typeless, facts({ ...PROPERTY, type: f("string", "password2") })), "never");
});

test("a property's name is read for security words with its separators and without, short words as whole parts", () => {
  const named = (rest) => propertyKind({ name: `x_acme_story.${rest}` });
  const security = [
    "case.pwd",
    "userpwd",
    "passphrase",
    "pass_phrase",
    "pass_word",
    "log_in.max",
    "log-in",
    "log.in",
    "otp",
    "case.otp.length",
    "pin",
    "case.pins",
    "pin_length",
    "pin2",
    "pin-code",
    "ssl.verify",
    "sslverify",
    "ssl_enabled",
    "tls.version",
    "ldap.server",
    "ldapserver",
    "sanitize",
    "sanitise_input",
    "escape_html",
    "escape.html",
    "xss.filter",
    "ip_filter",
    "case.bypass_checks",
    "allow_public",
    "o_auth",
  ];
  for (const name of security) assert.equal(named(name), "security-config", name);
  for (const name of ["shipping.max", "opinion", "laptop.model", "footprint.size", "crossline", "pinned.items", "bus.stops", "outlet", "compass", "css.order"])
    assert.equal(named(name), "config", name);
  assert.equal(named("catalog_index"), "security-config", "the known price: a word across separators in a harmless name");
});

test("the never list's properties and a property without its live record", () => {
  // The spelling of the name is refused later as `unknown`, or as `baseline`: only the never list answers `never`.
  for (const name of ["glide.sys.audit_x", " GLIDE.SYS.AUDIT_X"]) assert.equal(propertyKind({ name }), "never", name);
  const states = (property) => facts(PROPERTY, { live: { atDefault: {}, on: {}, javascript: false, ...property } });
  const set = { name: "x_acme_story.case.x", type: "string", value: "v" };
  assert.equal(kind(update("sys_properties", { value: "v" }), states({ property: { name: "glide.sys.audit_x", type: "string", restricted: false } })), "never");
  assert.equal(kind(update("sys_properties", set), states({ property: { name: "x_acme_story.case.x", type: "string", restricted: false } })), "config");
  assert.equal(kind(update("sys_properties", set), states({})), "unknown", "all of it set, the live property missing");
  for (const property of [null, [], { name: "x_acme_story.case.x", type: "string" }, { name: "x_acme_story.case.x", restricted: false }])
    assert.equal(kind(update("sys_properties", set), states({ property })), "unknown", JSON.stringify(property));
  assert.equal(kind(remove("sys_properties"), states({})), "unknown");
});

test("a platform table no row names is not the application's own, whatever the facts say", () => {
  const platform = { about: { table: "cmn_schedule", application: APP } };
  assert.equal(kind(insert("sys_choice", { name: "cmn_schedule", label: "L" }), facts(strings("name", "label"), platform)), "baseline");
  const column = insert("sys_dictionary", { name: "cmn_schedule", element: "u_size", internal_type: "string" });
  assert.equal(kind(column, facts(strings("name", "element", "internal_type"), platform)), "baseline");
});

test("the record a child record belongs to must be the application's own too, before and after a move", () => {
  const children = [
    ["sys_ui_policy_action", ["ui_policy"], "config"],
    ["sys_data_policy_rule", ["sys_data_policy"], "logic"],
    ["sys_atf_step", ["test"], "tests"],
    ["sys_atf_test_suite", ["parent"], "tests"],
    ["sys_atf_test_suite_test", ["test_suite", "test"], "tests"],
  ];
  for (const [table, names, expected] of children) {
    const hasTable = ["sys_ui_policy_action", "sys_data_policy_rule"].includes(table);
    const fields = strings("order", ...(hasTable ? ["table"] : []), ...(table === "sys_atf_step" ? ["inputs"] : []), ...names);
    const each = (value) => Object.fromEntries(names.map((name) => [name, value]));
    const given = (owners, more) => facts(fields, { ...(hasTable && about), ...(owners && { owners }), ...more });
    const values = { ...(hasTable && { table: OWN }), order: "1", ...each(ID) };
    const add = (owners, set = values) => kind(insert(table, set), given(owners));
    assert.equal(add(each(APP)), expected, table);
    assert.equal(add(undefined), "unknown", `${table}: no owner stated`);
    const { [names[0]]: _, ...lacking } = fields;
    const { [names[0]]: _v, ...unset } = values;
    assert.equal(
      kind(insert(table, unset), facts(lacking, { ...(hasTable && about), owners: { ...each(APP), [names[0]]: null } })),
      "unknown",
      "no such field",
    );
    for (const name of names) {
      assert.equal(add({ ...each(APP), [name]: OTHER }), "baseline", `${table}.${name}`);
      assert.equal(add({ ...each(APP), [name]: "global" }), "baseline", `${table}.${name}`);
      for (const owner of [undefined, null, "", 1]) assert.equal(add({ ...each(APP), [name]: owner }), "unknown", `${table}.${name} ${String(owner)}`);
      const { [name]: _n, ...without } = values;
      assert.equal(add({ ...each(APP), [name]: null }, without), expected, `${table} without ${name}`);
      assert.equal(add(each(APP), without), "unknown", `${table}: an owner stated, none set`);

      const states = (owners) => ({ live: { atDefault: { inputs: true }, on: {}, javascript: false, ...(owners !== undefined && { owners }) } });
      const move = (before) => kind(update(table, { [name]: ID }), given(each(APP), states(before)));
      assert.equal(move({ [name]: APP }), expected);
      assert.equal(move({ [name]: null }), expected);
      assert.equal(move({ [name]: OTHER }), "baseline", `${table} moved from another application's`);
      for (const before of [undefined, null, {}, []]) assert.equal(move(before), "unknown", `${table} moved from ${JSON.stringify(before)}`);
      assert.equal(kind(update(table, { order: "2" }), given({ ...each(APP), [name]: OTHER }, states())), "baseline", "an update that does not move it");
      assert.equal(kind(remove(table), given({ ...each(APP), [name]: OTHER }, states())), "baseline");
    }
    assert.equal(kind(update(table, { order: "2" }), given(each(APP), { live: { atDefault: { inputs: true }, on: {}, javascript: false } })), expected);
  }
});

test("an update that moves a record to another table needs the table it is about before", () => {
  const move = (before) => {
    const given = facts(POLICY, { ...about, ...live() });
    if (before !== undefined) given.live.about = before;
    return kind(update("sys_ui_policy", { table: OWN }), given);
  };
  assert.equal(move({ table: "x_acme_story_other", application: APP }), "config");
  for (const before of [undefined, null, {}, { table: OWN }]) assert.equal(move(before), "unknown", JSON.stringify(before));
  assert.equal(move({ table: "x_other_item", application: OTHER }), "baseline");
  for (const table of ["incident", "cmn_schedule"]) assert.equal(move({ table, application: APP }), "baseline", table);
});

test("a notification's and a step's fields that carry script count whatever type the read gives, and must be read", () => {
  const cases = [
    ["sysevent_email_action", { name: "n", collection: OWN, active: false }, ["advanced_condition", "message", "message_html", "message_text"], "logic"],
    ["sys_atf_step", { order: "1" }, ["inputs"], "tests"],
  ];
  for (const [table, values, scripts, expected] of cases) {
    const fields = { ...strings("name", "collection", "order", "test", ...scripts), active: f("boolean", "true") };
    const given = (types) => facts(types, { ...about, owners: { test: null } });
    assert.equal(kind(insert(table, values), given(fields)), expected);
    for (const name of scripts) {
      assert.equal(kind(insert(table, { ...values, [name]: "x" }), given(fields)), "code", `${table}.${name}`);
      const { [name]: _, ...partial } = fields;
      assert.equal(kind(insert(table, values), given(partial)), "unknown", `${table} without ${name}`);
    }
  }
});

test("javascript: hidden by control or default-ignorable characters or held by a reference", () => {
  for (const hidden of ["\u034f", "\u115f", "\u3164", "\ufe0f", "\u{e0100}", "\u00ad", "\u200d", "\u0001"])
    assert.equal(dataKind({ filter: `java${hidden}script:x` }), "code", hidden.codePointAt(0).toString(16));
  assert.equal(dataKind({ short_description: { ref: "javascript:x" } }), "code");
  assert.equal(dataKind({ short_description: { ref: "r2" } }), "data");
});

test("each guard answers by itself, with every other fact in order", () => {
  const reason = (op, given) => {
    const v = kindOf(op, given);
    return [v.kind, v.reason];
  };
  const platform = facts({ ...DATA_FIELDS, sys_created_by: f("string"), sys_domain: f("domain_id"), sys_scope: f("reference") }, own);
  for (const name of ["sys_created_by", "sys_domain"]) assert.equal(kind(insert(OWN, { [name]: "s" }), platform), "unknown", name);
  for (const scope of ["x_acme_story", "", " ", null, true, 1, { ref: "r1" }, APP.toUpperCase()])
    assert.deepEqual(reason(insert(OWN, { sys_scope: scope }), platform), ["unknown", "sys_scope names no application"], JSON.stringify(scope));
  assert.deepEqual(reason(insert(OWN, { short_description: "s" }), facts(DATA_FIELDS, { table: { application: APP, parents: ["sys_metadata"] } })), [
    "unknown",
    "an application file no row names",
  ]);

  const COLUMN = strings("name", "element", "internal_type");
  const values = { name: OWN, element: "u_size", internal_type: "string" };
  const states = { live: { atDefault: {}, on: {}, javascript: false, about: { table: OWN, application: APP } } };
  assert.equal(kind(insert("sys_dictionary", values), facts(COLUMN, about)), "schema:add-field");
  assert.equal(kind(update("sys_dictionary", values), facts(COLUMN, { ...about, ...states })), "schema", "an insert only");
  assert.equal(kind(insert("sys_dictionary", values), facts(COLUMN, { ...about, frame: null })), "schema", "in a frame only");

  assert.equal(dataKind({ short_description: "s" }, facts({ short_description: f("String") }, own)), "data");
  assert.equal(dataKind({ hook: "x" }, facts({ hook: f("SCRIPT_Plain") }, own)), "code");
  const removed = facts(POLICY, { ...about, ...live() });
  assert.equal(kind(remove("sys_ui_policy"), removed), "config");
  for (const set of [{ short_description: "s" }, {}, undefined]) assert.equal(kind({ ...remove("sys_ui_policy"), values: set }, removed), "unknown");
});

test("the answers at the edges: a property without a name or a frame, a column's reference, an emptied script field, a flag without a default", () => {
  const property = (values, more) => {
    const v = kindOf(insert("sys_properties", { type: "string", ...values }), facts(PROPERTY, more));
    return [v.kind, v.reason];
  };
  assert.deepEqual(property({ value: "v" }), ["unknown", "a property without a name"]);
  const outside = ["baseline", "a property outside the application's prefix"];
  for (const name of ["glide.x", "plain", "xacme.size"]) assert.deepEqual(property({ name }, { frame: null }), outside, name);
  assert.deepEqual(property({ name: "x_acme_story.size" }, { frame: null }), ["config", undefined], "without a frame the prefix is only a scope's form");
  assert.deepEqual(property({ name: "x_acme_story.login" }, { frame: null }), ["security-config", "a security property"]);

  const COLUMN = strings("name", "element", "column_label", "internal_type", "reference");
  const column = (values, more = about) => {
    const v = kindOf(insert("sys_dictionary", { name: OWN, element: "u_owner", internal_type: "reference", ...values }), facts(COLUMN, more));
    return [v.kind, v.reason];
  };
  assert.deepEqual(column({ reference: "incident" }), ["schema:add-field", undefined]);
  for (const reference of ["Bad Name", "", null, 1, { ref: "r1" }]) assert.deepEqual(column({ reference }), ["schema", undefined], JSON.stringify(reference));
  assert.deepEqual(column({ column_label: "javascript:x" }), ["schema", "a value holds javascript:"], "a stricter answer is the closed kind");
  assert.deepEqual(column({}, {}), ["schema", "the table the record is about is not known"]);

  const emptied = { ...POLICY, script_true: f("script_plain") };
  assert.equal(kind(policy({ script_true: null }), facts(emptied, about)), "config", "null is the empty default");
  assert.equal(kind(policy({ script_true: null }), facts(POLICY, about)), "code", "null is not the template");
  assert.equal(kind(policy({}), facts({ ...POLICY, run_scripts: f("boolean") }, about)), "config", "a flag without a default is off");
});

test("S1's kinds and kindsOf: each kind and table once, and what cannot be read is unknown", () => {
  const change = { v: 1, ops: [policy({}), policy({ order: 2 }), insert(OWN, { short_description: "s" })] };
  const given = (op) => (op.table === OWN ? facts(DATA_FIELDS, own) : facts({ ...POLICY, order: f("integer") }, about));
  assert.deepEqual(kindsOf(change, given), [
    { kind: "config", table: "sys_ui_policy" },
    { kind: "data", table: OWN },
  ]);
  assert.deepEqual(
    kindsOf(change).map((use) => use.kind),
    ["unknown", "unknown"],
  );
  for (const odd of [undefined, null, [], {}, { ops: [] }, { ops: { 0: change.ops[0] } }, { ops: ["sys_choice"] }, { ops: new Array(1) }, { ops: [null] }])
    assert.deepEqual(kindsOf(odd, given), [{ kind: "unknown", table: "" }]);
});

// ---------------------------------------------------------------------------------------------
// The data and its completeness

/** Every table or pattern the analyzer's data and the never list name. */
function sourceTables() {
  const capture = read("src/analyzer/data/update-capture.json");
  const rows = [read("src/analyzer/data/glide-api.json").tables, capture.tracked, capture.free, read("src/analyzer/data/hot-tables.json").tables];
  const never = NEVER_LIST.rows
    .flatMap((row) => row.match)
    .flatMap((m) => [...("tables" in m ? m.tables : []), ...("recordTables" in m ? m.recordTables : [])]);
  const names = [...rows.flat().map((row) => row.table), ...read("src/analyzer/data/code-tables.json").tables.map((row) => row.table), ...never];
  assert.ok(names.length > 100 && names.every((name) => typeof name === "string"));
  return [...new Set(names)];
}

const neverTables = NEVER_LIST.rows.flatMap((row) => row.match).filter((m) => "tables" in m && !m.fields && !m.fieldsContaining);
const covers = (pattern, name) =>
  pattern === name || (pattern.endsWith("*") && (name.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : matchesNeverPattern(pattern, name)));

/** The tables no row and no never matcher maps, after the file's own checks. `sys_*` maps no table it is not asked for by that name. */
function unmapped(raw, names) {
  const { tables } = validateKinds(raw);
  const patterns = [
    ...tables.map((row) => row.table).filter((table) => table !== "sys_*"),
    ...neverTables.flatMap((m) => m.tables.map((table) => ({ table, except: m.except ?? [] }))),
  ];
  return names.filter(
    (name) =>
      !(name === "sys_*" && tables.some((row) => row.table === name)) &&
      !patterns.some((p) => (typeof p === "string" ? covers(p, name) : covers(p.table, name) && !p.except.some((e) => covers(e, name)))),
  );
}

test("AC 4: every table of the analyzer's data and the never list maps once, with a source", () => {
  assert.deepEqual(unmapped(data(), sourceTables()), []);
});

test("AC 4: a planted unmapped table, a table mapped twice and a row without a source fail", () => {
  assert.deepEqual(unmapped(data(), [...sourceTables(), "sys_planted_table", "planted_table", "sys_pl*"]), ["sys_planted_table", "planted_table", "sys_pl*"]);
  const without = data();
  without.tables = without.tables.filter((row) => row.table !== "sys_choice");
  assert.deepEqual(unmapped(without, sourceTables()), ["sys_choice"]);

  const plant = (row) => {
    const d = data();
    d.tables.push({ table: "x_planted", kind: "code", verified: false, source: "planted", ...row });
    return () => validateKinds(d);
  };
  assert.doesNotThrow(plant({}));
  assert.throws(plant({ table: "sys_choice" }), /sys_choice is mapped twice/);
  assert.throws(plant({ table: "sys_user_has_role" }), /mapped twice: the never list/);
  assert.throws(plant({ table: "sys_auth_profile*" }), /mapped twice: the never list/);
  for (const source of [undefined, "", "  ", 1]) assert.throws(plant({ source }), /no source/);
  assert.throws(plant({ verified: "false" }), /no verified/);
  for (const name of ["Sys_x", " sys_x", "a*b", "*", "", 1]) assert.throws(plant({ table: name }), /no table name|no source/);
  for (const name of ["constructor", "Config", undefined]) assert.throws(plant({ kind: name }), /has no kind/);
  assert.throws(plant({ kind: "data" }), /live application only/);
  assert.throws(plant({ kind: "unknown" }), /without a reason/);
  for (const reason of ["", "  ", 1]) assert.throws(plant({ kind: "unknown", reason }), /without a reason/);
  assert.doesNotThrow(plant({ kind: "unknown", reason: "planted" }));
  for (const key of ["owners", "scriptFields", "runFlags"]) assert.throws(plant({ [key]: "script" }), /no list of names/, key);
  for (const key of ["runFlag", "scriptfields", "owner"]) assert.throws(plant({ [key]: ["x"] }), new RegExp(`unknown key ${key}`));
});

test("the other lists are checked the same way, and no row claims a live observation", () => {
  const broken = (change) => () => {
    const d = data();
    change(d);
    validateKinds(d);
  };
  assert.throws(
    broken((d) => (d.v = 2)),
    /not a v1/,
  );
  assert.throws(
    broken((d) => d.kinds.pop()),
    /has no row/,
  );
  assert.throws(
    broken((d) => d.kinds.push(d.kinds[0])),
    /mapped twice/,
  );
  assert.throws(
    broken((d) => (d.kinds[0].stage = "on")),
    /no stage/,
  );
  assert.throws(
    broken((d) => delete d.kinds[0].source),
    /no source/,
  );
  assert.throws(
    broken((d) => (d.kinds[0].reversibility = ["R4"])),
    /reversibility/,
  );
  assert.throws(
    broken((d) => d.plainTypes.push(d.scriptTypes[0])),
    /mapped twice/,
  );
  assert.throws(
    broken((d) => d.plainTypes.push({ ...d.plainTypes[0], type: "password2" })),
    /mapped twice/,
  );
  assert.throws(
    broken((d) => delete d.plainTypes[0].source),
    /no source/,
  );
  assert.throws(
    broken((d) => delete d.addField.source),
    /no source/,
  );
  assert.throws(
    broken((d) => delete d.addField),
    / is missing/,
  );
  assert.throws(
    broken((d) => (d.kinds[0].kind = "planted")),
    /the kind planted is no kind/,
  );
  assert.throws(
    broken((d) => (d.property.securityWords = [])),
    /no list of names/,
  );
  assert.throws(
    broken((d) => (d.tables = {})),
    /no list of rows/,
  );
  for (const part of [(d) => d, (d) => d.kinds[0], (d) => d.scriptTypes[0], (d) => d.plainTypes[0], (d) => d.addField, (d) => d.property])
    assert.throws(
      broken((d) => (part(d).planted = true)),
      /unknown key planted/,
      String(part),
    );
  for (const type of ["password2", "script", "xml", "conditions"]) {
    assert.throws(
      broken((d) => d.plainTypes.push({ ...d.plainTypes[0], type })),
      /mapped twice/,
      type,
    );
    assert.throws(
      broken((d) => d.addField.types.push(type)),
      /is no plain type/,
      type,
    );
    assert.throws(
      broken((d) => d.property.types.push(type)),
      /is a script or password type/,
      type,
    );
  }
  for (const type of ["script", "xml", "condition_string"])
    assert.throws(
      broken((d) => {
        d.plainTypes.push(d.scriptTypes.find((row) => row.type === type));
        d.scriptTypes = d.scriptTypes.filter((row) => row.type !== type);
      }),
      /is no script type/,
      type,
    );
  for (const key of ["securityWords", "securitySegments"])
    assert.throws(
      broken((d) => d.property[key].push("log_in")),
      /holds a separator/,
      key,
    );
  const d = data();
  assert.deepEqual(d.kinds.map((row) => row.kind).sort(), [...KIND_NAMES].sort());
  for (const row of [...d.kinds, ...d.tables, ...d.scriptTypes, ...d.plainTypes, d.addField, d.property]) assert.equal(row.verified, false);
});

test("the module is a leaf, and the fake has its functions", async () => {
  const source = readFileSync(path.join(root, "src/kinds/index.ts"), "utf8");
  const imports = [...source.matchAll(/from "([^"]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual([...new Set(imports)], ["../never/index.js", "../story/changeset.js", "../story/data/kinds.v1.json", "../story/types.js"]);
  assert.match(source, /import type \{[^}]*\} from "\.\.\/story\/changeset\.js"/);
  assert.deepEqual(Object.keys(fake).sort(), Object.keys(await import("../../build/kinds/index.js")).sort());
});
