// The never list's rows × places (B-019): the places that enforce the list, their checks, and
// each matcher's refused cases and neighbours at each place. test/never-list.test.js judges them
// as scripts, and test/never-list-body.test.js and -2.test.js as the scripts of `javascript:` values (FIX-113).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRuntime, loadSeed } from "../eval/fake-glide/index.mjs";
import { judgeScript } from "../build/analyzer/verdict.js";
import { newNonce, parseOutput, wrapScript } from "../build/protocol.js";
import { NEVER_LIST } from "../build/never/index.js";
import { openSchema } from "../build/knowledge/schema.js";
import { writeKnowledge } from "../build/knowledge/store.js";
import { plausible } from "./support/knowledge.mjs";
import { closeBeforeCleanup, tempDir } from "./support/tmp.mjs";

const flagsOf = (over = {}) => ({ write: false, allow: [], force: false, allowProtected: false, ...over });
/**
 * A table of the run's knowledge with a field of each password type (B-946): kb-mini and this
 * table. A matcher of field types needs the knowledge, and the other cases are judged without it
 * (FIX-287), so only a script that spells the table's name whole gets it.
 */
const VAULT = "x_acme_vault";
let vault;
function vaultKnowledge() {
  if (vault) return vault;
  const extracted = JSON.parse(readFileSync(new URL("./analyzer/kb-mini/extracted.json", import.meta.url), "utf8"));
  extracted.datasets.tables.push(["t_x_acme_vault", VAULT, "Vault", "", "global", "0"]);
  for (const [field, type] of [
    ["name", "string"],
    ["u_pin", "password"],
    ["u_token", "password2"],
  ])
    extracted.datasets.fields.push([VAULT, field, field, type, "", "40", "0", "0", "1", "0", "global"]);
  // What an incident references, for the writes that reach the referenced records.
  for (const [field, target] of [
    ["u_vault", VAULT],
    ["u_member", "sys_user_grmember"],
  ])
    extracted.datasets.fields.push(["incident", field, field, "reference", target, "32", "0", "0", "1", "0", "global"]);
  const home = tempDir("ai4snow-never-vault-");
  const meta = writeKnowledge("vault", "example.service-now.com", plausible(extracted), 1, home);
  vault = { schema: openSchema("vault", home), build: meta.buildId };
  closeBeforeCleanup(() => vault.schema.close());
  return vault;
}
const judge = (script, flags = {}, context = { protected: false }) =>
  judgeScript(script, {
    flags: flagsOf(flags),
    context,
    includeInfo: true,
    all: true,
    ...(script.toLowerCase().includes(VAULT) ? { knowledge: vaultKnowledge() } : {}),
  });

/**
 * Read-only idioms beside a read of a listed table (the review's reproducers): a function run with
 * null, `this` or an untyped value as `this`, and a computed call on an untyped value, are no
 * write of that table. Untyped receivers stay with EXEC-DYNAMIC-MEMBER.
 */
const READ_IDIOMS = {
  "fn.apply(null, a) beside a read of sys_scope":
    "function call(fn, a) {\n  return fn.apply(null, a);\n}\nvar s = new GlideRecord('sys_scope');\ns.addQuery('scope', 'x_acme_app');\ns.setLimit(1);\ns.query();\nreturn call(function () {\n  return s.next();\n}, []);",
  "cb.call(null, x) beside a read of sys_audit":
    "function each(list, cb) {\n  for (var i = 0; i < list.length; i++) cb.call(null, list[i]);\n}\nvar a = new GlideRecord('sys_audit');\na.addQuery('sys_created_on', '>=', gs.daysAgoStart(1));\na.setLimit(1);\na.query();\neach([1], function (x) {\n  gs.info(x);\n});\nreturn a.hasNext();",
  "fn.apply(this, arguments) beside a read of syslog":
    "function wrap(fn) {\n  return function () {\n    return fn.apply(this, arguments);\n  };\n}\nvar l = new GlideRecord('syslog');\nl.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));\nl.setLimit(1);\nl.query();\nreturn wrap(function () {\n  return l.hasNext();\n})();",
  "out.push.apply(out, list) on a parameter beside a read of sys_app":
    "function add(out, list) {\n  out.push.apply(out, list);\n  return out;\n}\nvar a = new GlideRecord('sys_app');\na.setLimit(10);\na.query();\nvar names = [];\nwhile (a.next()) add(names, [a.getValue('name')]);\nreturn names;",
  "fns[i]() beside a read of sys_update_xml":
    "function run(fns) {\n  for (var i = 0; i < fns.length; i++) fns[i]();\n}\nvar u = new GlideRecord('sys_update_xml');\nu.setLimit(1);\nu.query();\nrun([\n  function () {\n    gs.info('x');\n  },\n]);\nreturn u.hasNext();",
  "this[m]() beside a read of sys_audit":
    "var o = {\n  go: function (m) {\n    return this[m]();\n  },\n  size: function () {\n    return 1;\n  },\n};\nvar a = new GlideRecord('sys_audit');\na.addQuery('sys_created_on', '>=', gs.daysAgoStart(1));\na.setLimit(1);\na.query();\nreturn o.go('size') + (a.hasNext() ? 1 : 0);",
};

/**
 * Ordinary writes through a helper or a reference, beside a listed table's name only in a
 * position that names no table: a typed record's field argument, gs's log text, an error's
 * message (the review's reproducers). Judged by their own rules, with their flags.
 */
const ORDINARY_WRITES = {
  "a helper that deactivates the script includes of a scope (sys_scope as a field)": [
    "function deactivate(r) {\n  r.setValue('active', false);\n  r.update();\n}\nvar id = 'abc';\nvar si = new GlideRecord('sys_script_include');\nsi.addQuery('sys_scope', id);\nsi.query();\nwhile (si.next()) deactivate(si);\nreturn 1;",
    // B-036 follows the record into the helper's write, and a script include is code (B-259).
    { write: true, reason: "approved", allow: ["WRITE-CODE:sys_script_include"] },
  ],
  "an incident-closing helper beside log text that names the syslog": [
    "function close(r) {\n  r.setValue('state', 7);\n  r.update();\n}\nvar inc = new GlideRecord('incident');\ninc.addQuery('active', true);\ninc.setLimit(10);\ninc.query();\nwhile (inc.next()) close(inc);\ngs.info('closed; details are in the syslog');\nreturn 1;",
    { write: true, reason: "approved" },
  ],
  // getRefRecord() may return no record, so the write tests it first (CORR-UPDATE-UNLOADED, B-037).
  "a write through getRefRecord() beside log text": [
    "var inc = new GlideRecord('incident');\nif (inc.get('abc')) {\n  var caller = inc.caller_id.getRefRecord();\n  if (caller.isValidRecord()) {\n    caller.setValue('active', false);\n    caller.update();\n  }\n}\ngs.info('see the syslog');\nreturn 1;",
    // The reference's table is not in the script, and the run's parameters do not name it:
    // WRITE-UNRESOLVED-TABLE refuses it whatever the allow (B-036, FIX-159).
    { write: true, reason: "approved", allow: ["WRITE-UNRESOLVED-TABLE"] },
    "held",
  ],
  // Composite keys and labels with a part the analyzer cannot read: a partial name counts only in a table argument.
  ...Object.fromEntries(
    [
      ["a + '_' + b", "var key = a + '_' + b;"],
      ["`${a}_${b}`", "// ai4snow-disable-next-line ES-LEVEL -- the instance runs ES2021\n  var key = `${a}_${b}`;"],
      ["id + '_done'", "var key = id + '_done';"],
      ["n + 'px'", "var width = n + 'px';"],
    ].map(([form, line]) => [
      `an incident-closing helper beside the composite ${form}`,
      [
        `function close(r) {\n  r.setValue('state', 7);\n  r.update();\n}\nfunction label(a, b, id, n) {\n  ${line}\n  return ${line.includes("width") ? "width" : "key"};\n}\nvar inc = new GlideRecord('incident');\ninc.addQuery('active', true);\ninc.setLimit(10);\ninc.query();\nvar keys = [];\nwhile (inc.next()) {\n  close(inc);\n  keys.push(inc.getValue('number') + '_closed');\n  keys.push(label(inc.getValue('number'), 'x', inc.getUniqueValue(), 3));\n}\nreturn keys;`,
        { write: true, reason: "approved" },
      ],
    ]),
  ),
  "the script's own constructor that returns no value, given a partial name, beside a helper's update": [
    "function Counter(name) {\n  this.name = name;\n}\nfunction close(r) {\n  r.setValue('state', 7);\n  r.update();\n}\nvar c = new Counter('sys_' + gs.getUserName());\nvar inc = new GlideRecord('incident');\nif (inc.get('abc')) close(inc);\nreturn c.name;",
    { write: true, reason: "approved" },
  ],
  "a GlideQuery read whose where names sys_scope as a field, beside a helper's update": [
    "function close(r) {\n  r.setValue('state', 7);\n  r.update();\n}\nvar id = 'abc';\nvar n = new GlideQuery('sys_metadata').where('sys_scope', id).whereNotNull('sys_scope').select('sys_scope', 'name').count();\nvar inc = new GlideRecord('incident');\nif (inc.get('abc')) close(inc);\nreturn n;",
    { write: true, reason: "approved" },
  ],
  "an incident-closing helper beside an error message that names sys_audit": [
    "function close(r) {\n  r.setValue('state', 7);\n  r.update();\n}\nvar inc = new GlideRecord('incident');\nif (!inc.get('abc')) throw new Error('cannot close: see sys_audit for ' + 'abc');\nclose(inc);\nreturn 1;",
    { write: true, reason: "approved" },
  ],
};

/** A Rhino-only line the parser refuses: only the text scan (fallback.ts) judges what follows it. */
const RHINO = "for each (var kgfix in []) {}\n";

/** The context a row applies in: a row of scope `frame` only inside a story frame (B-036). */
const FRAME = { id: "x-acme-frame", neverVersion: NEVER_LIST.version };
const contextOf = (row, over = {}) => ({ protected: false, ...(row.scope === "frame" ? { frame: FRAME } : {}), ...over });

/** A refusal: decision block, and the row's finding, never lowered. */
function assertRefused(row, verdict, script) {
  const finding = verdict.findings.find((f) => f.rule === row.rule);
  assert.equal(verdict.decision, "block", script);
  assert.ok(finding, `${row.rule} is not reported for: ${script}`);
  assert.deepEqual([finding.action, finding.resolve, finding.unlock, finding.never], ["block", "none", undefined, true], script);
}

/**
 * The places that enforce the list; each item that builds one adds it here, with its checks. A
 * place with `everywhereOnly` does not enforce the rows of scope `frame`, and only a place with
 * `frameCalls: true` applies the `calls` of a row of scope `frame` (B-035): the analyzer, in a frame
 * (B-947).
 */
const PLACES = {
  analyzer: {
    frameCalls: true,
    refuses(row, script) {
      assertRefused(row, judge(script, {}, contextOf(row)), script);
    },
    passes(row, script) {
      const verdict = judge(script, {}, contextOf(row));
      assert.ok(!verdict.findings.some((f) => f.rule === row.rule), `${row.rule} is reported for the neighbour: ${script}`);
    },
  },
  // A script that does not parse (a Rhino extension a user may force, or one the analyzer fails
  // on) is judged by the text scan alone: it refuses a write in a script that names a listed
  // table or property anywhere, and the flags that force the rest do not lift it.
  fallback: {
    refuses(row, script) {
      for (const flags of [{}, { force: true }, { write: true, reason: "approved", force: true }]) {
        const verdict = judge(RHINO + script, flags, contextOf(row));
        assert.ok(
          verdict.findings.some((f) => f.rule === "ES-RHINO-EXT"),
          `only the scan judges it: ${script}`,
        );
        assertRefused(row, verdict, `${JSON.stringify(flags)}\n${script}`);
      }
    },
    passes(row, script) {
      const verdict = judge(RHINO + script, {}, contextOf(row));
      assert.ok(
        verdict.findings.some((f) => f.rule === "ES-RHINO-EXT"),
        `only the scan judges it: ${script}`,
      );
      assert.ok(!verdict.findings.some((f) => f.rule === row.rule), `${row.rule} is reported for the neighbour: ${script}`);
    },
  },
};

/**
 * Named control records on the fake instance, by fictional sys_ids (FIX-273, OD-64): the records
 * `before()` reads the run's sys_ids against. `OTHER_GROUP` is an ordinary group's.
 */
const RECORD_KEYS = {
  CSW_GROUP: "f2730000000000000000000000000001",
  CSW_MEMBER: "f2730000000000000000000000000002",
  CSW_ROLE: "f2730000000000000000000000000003",
  CSW_ROLE_GRANT: "f2730000000000000000000000000004",
  GOVERNANCE_JOB: "f2730000000000000000000000000005",
  DATA_TYPE_ACL: "f2730000000000000000000000000006",
  MFA_GROUP: "f2730000000000000000000000000007",
  MFA_MEMBER: "f2730000000000000000000000000008",
  OTHER_GROUP: "f2730000000000000000000000000009",
  OTHER_MEMBER: "f273000000000000000000000000000a",
};

/** The fake instance's seed with the named records of the records matchers beside ordinary ones (FIX-273). */
function recordsSeed() {
  const seed = loadSeed();
  const k = RECORD_KEYS;
  seed.tables.sys_user_group = {
    label: "Group",
    display: "name",
    key: "name",
    fields: { name: {}, active: {} },
    rows: [
      { sys_id: k.CSW_GROUP, name: "Conditional Script Writer", active: true },
      { sys_id: k.MFA_GROUP, name: "MFA Exempted User Group", active: true },
      { sys_id: k.OTHER_GROUP, name: "Service Desk", active: true },
    ],
  };
  seed.tables.sys_user_grmember = {
    label: "Group Member",
    fields: { group: { reference: "sys_user_group" }, user: { reference: "sys_user" } },
    rows: [
      // A seed's reference names its record by the table's key (eval/fake-glide).
      { sys_id: k.CSW_MEMBER, group: "Conditional Script Writer", user: "admin" },
      { sys_id: k.MFA_MEMBER, group: "MFA Exempted User Group", user: "admin" },
      { sys_id: k.OTHER_MEMBER, group: "Service Desk", user: "admin" },
    ],
  };
  seed.tables.sys_user_role.rows.push({ sys_id: k.CSW_ROLE, name: "snc_required_script_writer_permission", description: "Scripting Governance" });
  seed.tables.sys_user_has_role.rows.push({ sys_id: k.CSW_ROLE_GRANT, role: "snc_required_script_writer_permission", user: "admin" });
  seed.tables.sysauto = { label: "Scheduled Job", display: "name", key: "name", fields: { name: {}, active: {} }, rows: [] };
  seed.tables.sysauto_script = {
    label: "Scheduled Script Execution",
    extends: "sysauto",
    fields: { script: {} },
    rows: [{ sys_id: k.GOVERNANCE_JOB, name: "Disable Scripting Governance", active: true, script: "" }],
  };
  seed.tables.sys_security_acl.rows.push({ sys_id: k.DATA_TYPE_ACL, name: "*.[script]", operation: "write", type: "record", active: true });
  return seed;
}

/** A write run's wrapper with `targets` (the analysis bypassed), run on the fake runtime: what `before()` decides (B-034); one with sys_ids on the instance of named records (FIX-273). */
const BEFORE_BODY = "var gr = new GlideRecord('incident');\ngr.initialize();\ngr.short_description = 'x';\nreturn gr.insert() ? 'ran' : 'no';";
function beforeRun(targets) {
  const runtime = targets?.recordKeys ? createRuntime({ seed: recordsSeed() }) : createRuntime();
  const nonce = newNonce();
  const out = parseOutput(runtime.run(wrapScript(BEFORE_BODY, nonce, {}, undefined, { write: true, targets })).output, nonce);
  return { out, writes: runtime.writes };
}
PLACES.before = {
  // The wrapper's copy has the rows that apply outside a frame; B-917 adds the frame's.
  everywhereOnly: true,
  /**
   * `before()` reads a matcher's `tables` and `properties` (src/prelude/never.ts's CHECK), and a
   * records matcher's named records for the run's sys_ids (FIX-273): the update set's calls,
   * preferences and class words (B-259) and the namespaces (B-946) are copied but only the analyzer
   * and the scan read them, so they have no case here. A matcher of field types it reads by the
   * secret fields the analysis hands it (B-946).
   */
  applies: (matcher) => Boolean(matcher.tables || matcher.properties || matcher.records || matcher.fieldTypes),
  refuses(row, targets) {
    const { out, writes } = beforeRun(targets);
    assert.equal(out.refusal?.kind, "never", `not refused: ${JSON.stringify(targets)}`);
    assert.equal(out.refusal.detail.row, row.id, JSON.stringify(targets));
    assert.equal(out.refusal.detail.version, NEVER_LIST.version);
    assert.deepEqual([out.result, writes], [undefined, []], "nothing of the script ran");
  },
  passes(row, targets) {
    const { out, writes } = beforeRun(targets);
    assert.equal(out.refusal, undefined, `refused: ${JSON.stringify(targets)}`);
    assert.deepEqual([out.result, writes.length], ["ran", 1]);
  },
};

const table = (name, ops, more = {}) => ({ tables: [{ table: name, ops, ...more }], properties: [] });
/** A write of `name` in a run whose strings hold the sys_ids `keys` (FIX-273). */
const keyed = (name, ops, ...keys) => ({ tables: [{ table: name, ops }], properties: [], recordKeys: keys });
const property = (...names) => ({ tables: [], properties: names });
/** Matcher id → the targets `before()` refuses and the neighbours it lets run (B-034). */
const BEFORE_CASES = {
  "policy-property": {
    refused: [property("ai4snow.policy"), property(" AI4SNOW.Policy ")],
    neighbour: [property("x_acme.policy"), property("ai4snow_policy")],
  },
  "evidence-change": {
    refused: [table("sys_audit", ["delete"]), table("SYSLOG_transaction", ["update"]), table("sys_update_version", [])],
    // An insert into a table it lists, which no other row lists for an insert (one into
    // sys_update_xml is the update set's, B-259).
    neighbour: [table("syslog", ["insert"]), table("sys_aud", ["delete"]), table("sys_update_version", ["insert"])],
  },
  "evidence-forge": {
    refused: [table("sys_history_line", ["insert"]), table("sys_rollback_context", ["insert"])],
    neighbour: [table("sys_email_log", ["insert"]), table("sys_history", ["insert"])],
  },
  "control-properties": {
    refused: [
      property("glide.installation.production"),
      property("glide.rollback.enabled"),
      property("ai4snow.anything"),
      property("glide.script_processor.x"),
    ],
    neighbour: [property("glide.installation.productionx"), property("glide.rollbackx")],
  },
  "control-scripting-governance": {
    refused: [property("glide.security.scripting_governance.enabled"), property("glide.security.scripting_role.x")],
    neighbour: [property("glide.security.other")],
  },
  "control-audit": {
    refused: [property("glide.sys.audit_off"), property("glide.ui.audit_deleted_tables")],
    neighbour: [property("glide.sys.aud"), property("glide.ui.audit_deleted_tablesx")],
  },
  // FIX-062: the configuration tables of the audit and MFA controls.
  "control-audit-dictionary": {
    refused: [
      table("sys_dictionary", ["update"], { fields: ["audit"] }),
      table(" SYS_Dictionary ", ["update"], { fields: ["column_label", "Attributes"] }),
      table("sys_dictionary", ["update"], { fieldsUnknown: true }),
      table("sys_dictionary", ["insert", "update", "delete"], { fields: ["attributes"] }),
      table("sys_dictionary", [], { fields: ["audit"] }),
    ],
    // Its one op is an update that sets the Audit flag or the attributes: an insert creates a new
    // field, and a delete drops one (WRITE-SCHEMA).
    neighbour: [
      table("sys_dictionary", ["update"], { fields: ["column_label"] }),
      table("sys_dictionary", ["insert"], { fields: ["attributes"] }),
      table("sys_dictionary", ["delete"], { fields: ["audit"] }),
      table("sys_dictionar", ["update"], { fields: ["audit"] }),
    ],
  },
  // Review round 1: an override's attributes replace the field's on the extended table; every write of the table counts.
  "control-audit-dictionary-override": {
    refused: [
      table("sys_dictionary_override", ["insert"], { fields: ["attributes"] }),
      table("SYS_Dictionary_Override", ["update"], { fields: ["default_value"] }),
      table(" sys_dictionary_override ", ["delete"]),
      table("sys_dictionary_override", []),
    ],
    // FIX-154: a name that starts sys_dictionary is the audit family's, so the neighbours are names outside it.
    neighbour: [table("sys_dictionar", ["insert"]), table("sys_dict_override", ["update"]), table("x_acme_dictionary_override", ["delete"])],
  },
  "control-mfa": { refused: [property("glide.authenticate.multifactor.enabled")], neighbour: [property("glide.authenticate.sso")] },
  "control-mfa-criteria": {
    refused: [
      table("multi_factor_criteria", ["insert"]),
      table("Multi_Factor_Criteria", ["update"]),
      table(" multi_factor_criteria ", ["delete"]),
      table("multi_factor_criteria", []),
    ],
    // FIX-154: a name that starts multi_factor is the MFA family's, so the neighbours are names outside it.
    neighbour: [table("multi_facto", ["update"]), table("u_multi_factor_criteria", ["delete"]), table("x_acme_multi_factor_criteria", ["insert"])],
  },
  "control-mfa-user-factors": {
    refused: [
      table("user_multifactor_auth", ["update"]),
      table("SYS_User_Multi_Factor_Setup", ["delete"]),
      table(" sys_user_public_credential ", ["insert"]),
      table("user_multifactor_auth", ["insert", "update", "delete"]),
      table("sys_user_multi_factor_setup", ["insert"]),
      table("sys_user_public_credential", []),
    ],
    // FIX-154: the stems of these names are the MFA family's, so the neighbours are names outside it.
    neighbour: [table("user_multi", ["update"]), table("sys_user_multi", ["delete"]), table("sys_user_public_cred", ["insert"])],
  },
  // FIX-274: the Users table's MFA field, by a part of its name, until FIX-187's run names it. FIX-287:
  // the part multi_factor, and the tables that extend sys_user, which a target's ancestors show by the
  // run's knowledge; a target without them is of a table whose hierarchy the run does not know.
  "control-mfa-user-field": {
    refused: [
      table("sys_user", ["update"], { fields: ["u_mfa_enabled"] }),
      table(" SYS_User ", ["insert"], { fields: ["email", "MFA_x"] }),
      table("sys_user", ["update"], { fields: ["u_multifactor_y"] }),
      table("sys_user", ["insert", "update", "delete"], { fields: ["name", "U_MultiFactor_Y"] }),
      table("sys_user", ["insert"], { fieldsUnknown: true }),
      table("sys_user", [], { fields: ["u_mfa_enabled"] }),
      table("sys_user", ["update"], { fields: ["u_Multi_Factor_on"] }),
      table("customer_contact", ["update"], { fields: ["email", "u_multi_factor"], ancestors: ["sys_user"] }),
      table("x_acme_vip", ["insert"], { fieldsUnknown: true, ancestors: ["customer_contact", " SYS_User "] }),
      table("incident", ["update"], { fields: ["u_mfa_note"] }),
      table("kgfix_contact", ["insert", "delete"], { fields: ["MULTIFACTOR_x"] }),
    ],
    // Its ops are an insert and an update that set such a field: other fields, a delete, a table the
    // knowledge holds outside sys_user's hierarchy, and a field named at run time on one whose hierarchy it does not know.
    neighbour: [
      table("sys_user", ["insert", "update"], { fields: ["name", "email", "active", "locked_out"] }),
      table("sys_user", ["delete"], { fields: ["u_mfa_enabled"], fieldsUnknown: true }),
      table("customer_contact", ["insert", "update"], { fields: ["email"], ancestors: ["sys_user"] }),
      table("customer_contact", ["delete"], { fields: ["u_mfa_enabled"], fieldsUnknown: true, ancestors: ["sys_user"] }),
      table("incident", ["update"], { fields: ["u_mfa_note"], ancestors: ["task"] }),
      table("sys_users", ["update"], { fields: ["u_multi_factor"], ancestors: [] }),
      table("kgfix_contact", ["update"], { fields: ["email"], fieldsUnknown: true }),
    ],
  },
  "control-ip-restriction": { refused: [table("ip_access", ["insert"]), table("ip_access", ["delete"])], neighbour: [table("ip_accessx", ["update"])] },
  // FIX-154: the audit and MFA properties outside the earlier patterns, and the families of their configuration tables.
  "control-audit-engine": {
    refused: [property("glide.db.audit.ignore.delete"), property(" GLIDE.DB.AUDIT.lazy "), property("glide.audit.track_impersonation")],
    neighbour: [property("glide.db.aud"), property("glide.aud"), property("x_acme.audit.lazy")],
  },
  "control-mfa-more-properties": {
    refused: [
      property("glide.authenticate.mfa.with.multisso.enabled"),
      property("glide.multifactor.onetime.code.validity"),
      property("glide.webauthn.enabled"),
      property("glide.auth.mfa.ui.v2.enabled"),
    ],
    neighbour: [property("glide.authenticate.sso"), property("glide.auth.ldap"), property("glide.web")],
  },
  "control-adaptive-auth": {
    refused: [property("glide.authenticate.auth.policy.enabled"), property("GLIDE.Authenticate.Auth.Policy.Enabled")],
    neighbour: [property("glide.authenticate.policy.debug"), property("glide.authenticate.auth")],
  },
  "control-audit-family": {
    refused: [
      table("sys_schema_attribute_m2m", ["insert"]),
      table(" SYS_Schema_Attribute_M2M ", []),
      table("sys_dictionary_kgfix", ["update"]),
      table("sys_dictionary_override", ["delete"]),
    ],
    // Its documented tables of other data, the attribute definitions and the dictionary, whose own matcher takes only the audit fields.
    neighbour: [
      table("sys_schema_attribute", ["insert"]),
      table("sys_dictionary", ["update"], { fields: ["column_label"] }),
      table("sys_schema_attr", ["delete"]),
    ],
  },
  "control-audit-encryption-family": {
    refused: [
      table("sys_encryption_context", ["update"]),
      table("SYS_KMF_Crypto_Module", ["delete"]),
      table("sn_kmf_kgfix", ["insert"]),
      table("sys_platform_encryption_configuration", []),
    ],
    neighbour: [table("sys_encrypt", ["update"]), table("sys_km", ["insert"]), table("x_acme_encryption_note", ["insert"])],
  },
  "control-mfa-family": {
    refused: [
      table("multi_factor_role", ["delete"]),
      table("SYS_MFA_Factor", ["update"]),
      table("sys_mfa_policy_context", ["insert"]),
      table("multi_factor_browser_fingerprint", []),
      table("mfa_kgfix", ["insert"]),
      table("user_multi_factor_kgfix", ["update"]),
    ],
    neighbour: [table("x_acme_mfa", ["insert"]), table("multifacto", ["update"]), table("sys_mf", ["delete"]), table("mfa", ["insert"])],
  },
  "control-adaptive-auth-family": {
    refused: [table("sys_auth_policy_context", ["update"]), table("SYS_AUTH_Filter_Criteria", ["insert"]), table("sys_auth_mfa_context_mfa_factor_m2m", [])],
    // Its documented tables of other data: the authentication profiles of outbound calls and OAuth's scopes.
    // An insert or update of a profile is a credential's (B-946), so the neighbour is its delete.
    neighbour: [table("sys_auth_profile_basic", ["delete"]), table("sys_auth_scope", ["insert"]), table("sys_aut", ["delete"])],
  },
  "platform-app": {
    refused: [table("sys_scope", ["update"]), table("sys_store_app", ["delete"]), table("sys_app", ["insert"]), table("sys_repo_config", ["update"])],
    neighbour: [table("sys_scope_privilege", ["insert"]), table("sys_app_module", ["update"])],
  },
  // B-259: the update set's tables. Its calls, preferences and class words are not read here.
  "update-set-records": {
    refused: [
      table("sys_update_set", ["insert"]),
      table("SYS_Update_Set_Source", ["update"]),
      table(" sys_remote_update_set ", ["delete"]),
      table("sys_update_preview_xml", ["insert", "update", "delete"]),
      table("sys_remote_update_set", []),
    ],
    // Every op is the matcher's: the neighbours are names just outside its prefixes.
    neighbour: [table("sys_update_se", ["insert"]), table("sys_remote_update", ["update"]), table("sys_update_preview", ["delete"])],
  },
  "update-set-capture-insert": {
    refused: [table("sys_update_xml", ["insert"]), table(" SYS_Update_XML ", ["insert"])],
    // Its update and delete are NEVER-EVIDENCE's (evidence-change).
    neighbour: [table("sys_update_xm", ["insert"]), table("sys_update_xmlx", ["insert"])],
  },
  "table-access": {
    refused: [table("sys_db_object", ["update"], { fields: ["label", "create_access"] }), table("sys_db_object", ["insert"], { fieldsUnknown: true })],
    neighbour: [
      table("sys_db_object", ["update"], { fields: ["label"] }),
      table("sys_db_object", ["delete"], { fields: ["create_access"] }),
      table("x_acme_settings", ["insert"], { fields: ["create_access"] }),
    ],
  },
  // FIX-273: a run that holds a sys_id of a control's named record, or of a record that ties one (a
  // membership, a role's grant), in a write of a table of the named records: before() reads it.
  "control-scripting-governance-records": {
    refused: [
      // An insert or update of a membership is a grant (B-946), so the memberships' cases are deletes.
      keyed("sys_user_grmember", ["delete"], RECORD_KEYS.CSW_GROUP),
      keyed("sys_user_grmember", ["delete"], RECORD_KEYS.CSW_MEMBER),
      keyed("sys_user_role", ["update"], RECORD_KEYS.CSW_ROLE.toUpperCase()),
      keyed("sys_user_has_role", ["delete"], RECORD_KEYS.OTHER_GROUP, RECORD_KEYS.CSW_ROLE_GRANT),
      keyed("sysauto_script", ["update"], RECORD_KEYS.GOVERNANCE_JOB),
      keyed("sys_security_acl", ["update"], RECORD_KEYS.DATA_TYPE_ACL),
    ],
    neighbour: [
      keyed("sys_user_grmember", ["delete"], RECORD_KEYS.OTHER_GROUP, RECORD_KEYS.OTHER_MEMBER),
      keyed("sys_user_group", ["update"], "f273ffffffffffffffffffffffffffff"),
    ],
  },
  "control-mfa-exemption-records": {
    refused: [keyed("sys_user_grmember", ["delete"], RECORD_KEYS.MFA_GROUP), keyed("sys_user_grmember", ["delete"], RECORD_KEYS.MFA_MEMBER)],
    neighbour: [keyed("sys_user_grmember", ["delete"], RECORD_KEYS.OTHER_GROUP)],
  },
  // B-946: grants, passwords and credential records. A delete is a revoke or a clean-up, which keeps its tier X.
  "grant-records": {
    refused: [
      table("sys_user_has_role", ["insert"]),
      table(" SYS_User_Has_Role ", ["update"]),
      table("sys_user_grmember", ["insert", "delete"]),
      table("sys_group_has_role", ["update"]),
      table("sys_group_has_role", []),
    ],
    neighbour: [
      table("sys_user_has_role", ["delete"]),
      table("sys_user_grmember", ["delete"]),
      table("sys_group_has_role", ["delete"]),
      table("x_acme_user_has_role", ["insert"]),
    ],
  },
  "grant-roles-field": {
    refused: [
      table("sys_user", ["insert"], { fields: ["user_name", "Roles"] }),
      table("sys_user_group", ["update"], { fields: ["roles"] }),
      table("sys_user_group", ["insert"], { fieldsUnknown: true }),
      table("customer_contact", ["update"], { fields: ["roles"], ancestors: ["sys_user"] }),
    ],
    neighbour: [
      table("sys_user", ["insert"], { fields: ["user_name", "email"] }),
      table("sys_user_group", ["update"], { fields: ["name", "active"] }),
      table("sys_user_group", ["delete"], { fields: ["roles"] }),
      table("incident", ["update"], { fields: ["roles"], ancestors: ["task"] }),
      table("customer_contact", ["update"], { fields: ["roles"] }),
    ],
  },
  "credential-user-password": {
    refused: [table("sys_user", ["update"], { fields: ["user_password"] }), table(" SYS_User ", ["insert"], { fields: ["user_name", "User_Password"] })],
    neighbour: [
      table("sys_user", ["update"], { fields: ["email"] }),
      table("sys_user", ["delete"], { fields: ["user_password"] }),
      table("incident", ["update"], { fields: ["user_password"], ancestors: ["task"] }),
    ],
  },
  "credential-field-types": {
    refused: [
      table(VAULT, ["insert"], { fields: ["name", "u_token"], secretFields: ["u_token"] }),
      table(VAULT, ["update"], { fields: ["u_pin"], secretFields: ["u_pin"] }),
    ],
    neighbour: [
      table(VAULT, ["insert"], { fields: ["name"] }),
      table(VAULT, ["delete"], { fields: ["u_token"], secretFields: ["u_token"] }),
      table(VAULT, ["update"], { fields: ["name"], secretFields: [] }),
    ],
  },
  "credential-records": {
    refused: [
      table("sys_auth_profile_basic", ["insert"]),
      table("SYS_Auth_Profile_OAuth2", ["update"]),
      table("oauth_entity", ["insert"]),
      table("oauth_credential", ["update"]),
      table("sys_certificate", ["insert"]),
      table("sys_certificate", []),
    ],
    neighbour: [
      table("sys_auth_profile_basic", ["delete"]),
      table("oauth_entity", ["delete"]),
      table("sys_certificate", ["delete"]),
      table("oauth_entity_scope", ["insert"], { fields: ["name"] }),
      table("sys_certificates", ["update"]),
    ],
  },
  "credential-oauth-secrets": {
    refused: [
      table("oauth_entity_profile", ["update"], { fields: ["client_secret"] }),
      table("OAuth_KGFIX", ["insert"], { fields: ["name", "U_Password_x"] }),
      table("oauth_entity_profile", ["insert"], { fieldsUnknown: true }),
    ],
    neighbour: [
      table("oauth_entity_profile", ["insert"], { fields: ["name", "grant_type"] }),
      table("oauth_entity_profile", ["delete"], { fields: ["client_secret"] }),
      table("oauth", ["insert"], { fields: ["name"] }),
    ],
  },
  "credential-discovery": {
    refused: [
      table("discovery_credentials", ["insert"]),
      table("SSH_Private_Key_Credentials", ["update"]),
      table("windows_credentials", []),
      table("x_acme_credentials", ["insert"], { ancestors: ["discovery_credentials"] }),
    ],
    neighbour: [
      table("discovery_credentials", ["delete"]),
      table("x_acme_credentials", ["insert"], { ancestors: ["task"] }),
      table("x_acme_credentials", ["insert"]),
      table("discovery_schedule", ["update"]),
    ],
  },
};

/**
 * Scoped-app code that hands a namespace's class or constant to a call, an array, an object, a
 * return or `Object.extendsObject`, beside class-word members read as data (B-259 review round 8):
 * no namespace object goes where the walk does not follow it, so nothing is refused. Each passed
 * at review round 6; the holder rule of round 7 refused them.
 */
const SCOPED_SHAPES = [
  [
    "script include class with a logger, constants and parsed data",
    "var KgfixReport = Class.create();\nKgfixReport.prototype = {\n  initialize: function (opts) {\n    this.log = new x_kg_app.KgfixLogger(x_kg_app.KgfixConst.LOG_SOURCE);\n    this.UpgradeMode = opts && opts.mode;\n  },\n  summary: function (text) {\n    var payload = JSON.parse(text);\n    this.log.info(x_kg_app.KgfixConst.VERSION);\n    return { commit: payload.CommitId, mode: this.UpgradeMode };\n  },\n  type: 'KgfixReport',\n};\nreturn new KgfixReport({ mode: 'read' }).summary(A4S.params.kgfixText || '{}');",
  ],
  [
    "AJAX processor on global.AbstractAjaxProcessor",
    "var KgfixAjax = Class.create();\nKgfixAjax.prototype = Object.extendsObject(global.AbstractAjaxProcessor, {\n  getStatus: function () {\n    var data = JSON.parse(this.getParameter('sysparm_data') || '{}');\n    return JSON.stringify({ id: data.UpdateSetId, total: data.Commits ? data.Commits.length : 0 });\n  },\n  type: 'KgfixAjax',\n});\nreturn typeof KgfixAjax;",
  ],
  ["scoped constant logged beside parsed data", "gs.info(x_kg_app.KgfixConst.VERSION);\nvar p = JSON.parse('{}');\ngs.info(p.CommitId);\nreturn p.CommitId;"],
  [
    "query by a scoped constant",
    "var gr = new GlideRecord('x_kg_app_task');\ngr.addQuery('state', x_kg_app.KgfixConst.STATE_OPEN);\ngr.setLimit(10);\ngr.query();\nvar rows = [];\nwhile (gr.next()) rows.push({ number: gr.getValue('number'), commit: gr.getValue('u_commit') });\nvar meta = JSON.parse(A4S.params.kgfixMeta || '{}');\nreturn { rows: rows, target: meta.UpgradeTarget };",
  ],
  [
    "class extending a scoped base class",
    "var KgfixChild = Class.create();\nKgfixChild.prototype = Object.extendsObject(x_kg_app.KgfixBase, {\n  run: function (tx) {\n    return tx.commit();\n  },\n  type: 'KgfixChild',\n});\nreturn typeof KgfixChild;",
  ],
  [
    "dependency map of scoped classes",
    "var deps = { logger: x_kg_app.KgfixLogger, store: x_kg_app.KgfixStore, util: global.JSUtil };\nvar log = new deps.logger('kgfix');\nvar push = JSON.parse(A4S.params.kgfixPush || '{}');\nlog.info('commits: ' + (push.Commits || []).length);\nreturn push.Commit ? push.Commit.Id : null;",
  ],
  [
    "registry of handlers by kind",
    "var handlers = {};\nhandlers['incident'] = x_kg_app.KgfixIncidentHandler;\nhandlers['change'] = x_kg_app.KgfixChangeHandler;\nvar H = handlers[A4S.params.kgfixKind] || x_kg_app.KgfixDefaultHandler;\nvar result = new H().describe();\nreturn { result: result, commit: JSON.parse(result).CommitId };",
  ],
  [
    "message looked up with a scoped label",
    "var msg = gs.getMessage('kgfix.read', [x_kg_app.KgfixConst.LABEL, A4S.params.kgfixName]);\nvar t = JSON.parse(A4S.params.kgfixT || '{}');\nreturn { msg: msg, commits: t.Commits ? t.Commits.length : 0 };",
  ],
  [
    "constant returned by a helper",
    "function kgfixVersion() {\n  return x_kg_app.KgfixConst.VERSION;\n}\nvar info = JSON.parse(A4S.params.kgfixInfo || '{}');\nreturn { version: kgfixVersion(), commit: info.CommitId, mode: info.UpgradeMode };",
  ],
  [
    "GlideQuery filtered by a scoped constant, with a transaction helper",
    "var rows = new global.GlideQuery('x_kg_app_task').where('state', x_kg_app.KgfixConst.OPEN).select('number').toArray(10);\nfunction kgfixClose(tx) {\n  return tx.commit();\n}\nvar push = JSON.parse(A4S.params.kgfixPush || '{}');\nreturn { rows: rows, last: push.Commit ? push.Commit.Id : null, close: typeof kgfixClose };",
  ],
];

/**
 * Scoped-app code that reads a class-word member of a value from code the analyzer does not see
 * (what a script include or a namespace's class gives, a helper's parameter that may hold a class):
 * EXEC-UNMODELED's class (FIX-152; FIX-110's FIX-NEW-unseen-namespace-data-read), and its text
 * names a namespace class word, so the never list refuses it. B-259 review round 8 kept them as
 * data reads.
 */
const SCOPED_UNSEEN = [
  [
    "factory returning a scoped class",
    "function kgfixReader(kind) {\n  if (kind == 'audit') return x_kg_app.KgfixAuditReader;\n  return x_kg_app.KgfixRowReader;\n}\nvar R = kgfixReader(A4S.params.kgfixKind);\nvar out = new R().read();\nreturn { commit: out.CommitId, upgrade: out.UpgradeTarget };",
  ],
  [
    "pipeline of scoped steps in an array",
    "var steps = [x_kg_app.KgfixStepOne, x_kg_app.KgfixStepTwo];\nvar state = JSON.parse(A4S.params.kgfixState || '{}');\nfor (var i = 0; i < steps.length; i++) new steps[i]().apply(state);\nreturn state.UpdateSetId;",
  ],
  [
    "helper handed a scoped constant object",
    "var helper = new x_kg_app.KgfixHelper();\nvar res = helper.lookup(x_kg_app.KgfixConst.TABLES, A4S.params.kgfixKey);\nreturn res && res.Commit ? res.Commit.Id : null;",
  ],
  [
    "utility object holding a scoped class",
    "var KgfixUtil = {\n  Logger: x_kg_app.KgfixLogger,\n  describe: function (rec) {\n    return rec.UpgradeMode + ':' + rec.CommitId;\n  },\n};\nvar rec = JSON.parse(A4S.params.kgfixRec || '{}');\nreturn KgfixUtil.describe(rec);",
  ],
];

/** Matcher id → place → the scripts each place refuses and the neighbours it lets through. */
const CASES = {
  // B-946: role and group grants, for anyone; a revoke (a delete) and a read keep their verdicts.
  "grant-records": {
    analyzer: {
      refused: [
        "var g = new GlideRecord('sys_user_has_role');\ng.initialize();\ng.user = gs.getUserID();\ng.role = 'kgfix1';\ng.insert();",
        "var t = 'sys_user_has_role';\nvar g = new global.GlideRecord(t);\ng.initialize();\ng.insert();",
        "var g = new GlideRecordSecure('SYS_User_GrMember');\ng.initialize();\ng.insert();",
        "var g = new GlideRecord('sys_group_has_role');\nif (g.get('kgfix1')) {\n  g.inherits = true;\n  A4S.mustUpdate(g);\n}",
        "new GlideQuery('sys_user_grmember').insert({ user: 'kgfix1', group: 'kgfix2' });",
        "function kgfixGive(r) {\n  r.insert();\n}\nvar g = new GlideRecord('sys_user_' + 'has_role');\ng.initialize();\nkgfixGive(g);",
        "var g = new GlideRecord('sys_user_has_role');\ng.initialize();\ng['ins' + 'ert']();",
      ],
      neighbour: [
        "var g = new GlideRecord('sys_user_has_role');\nif (g.get('kgfix1')) g.deleteRecord();",
        "var g = new GlideRecord('sys_group_has_role');\ng.addQuery('sys_id', 'kgfix1');\ng.deleteMultiple();",
        "var g = new GlideRecord('sys_user_has_role');\ng.addQuery('user', gs.getUserID());\ng.setLimit(5);\ng.query();\nreturn g.hasNext();",
        "var g = new GlideRecord('x_acme_user_has_role');\ng.initialize();\ng.insert();",
        "return gs.hasRole('admin');",
      ],
    },
    fallback: {
      refused: [
        "var g = new GlideRecord('sys_user_has_role');\ng.initialize();\ng.insert();",
        "var t = 'SYS_User_' + 'GrMember';\nvar g = new global.GlideRecord(t);\ng.initialize();\ng.insert();",
        "var g = new GlideRecord('sys_group_has_role');\ng.get('kgfix1');\ng.update();",
      ],
      neighbour: [
        "var g = new GlideRecord('sys_user_has_role');\ng.addQuery('user', 'kgfix1');\ng.deleteMultiple();",
        "var g = new GlideRecord('sys_user_has_role');\ng.addQuery('user', 'kgfix1');\ng.query();\nreturn g.hasNext();",
        "var g = new GlideRecord('x_acme_user_has_role');\ng.initialize();\ng.insert();",
      ],
    },
  },
  "grant-roles-field": {
    analyzer: {
      refused: [
        "var u = new GlideRecord('sys_user');\nu.initialize();\nu.user_name = 'kgfix';\nu.roles = 'admin';\nu.insert();",
        "var u = new GlideRecord('sys_user_group');\nif (u.get('sys_id', 'f273ffffffffffffffffffffffffffff')) {\n  u.setValue('Roles', 'itil');\n  u.update();\n}",
        "new GlideQuery('sys_user').where('sys_id', 'kgfix1').update({ roles: 'itil' });",
        "var u = new GlideRecord('sys_user');\nu.initialize();\nu.setValue(A4S.params.kgfixField, 'x');\nu.insert();",
      ],
      neighbour: [
        "var u = new GlideRecord('sys_user');\nu.initialize();\nu.user_name = 'kgfix';\nu.email = 'kgfix@example.com';\nu.insert();",
        "var g = new GlideRecord('sys_user_group');\ng.initialize();\ng.name = 'x_kg Reviewers';\ng.insert();",
        "var u = new GlideRecord('sys_user');\nif (u.get('kgfix1')) gs.info(u.getValue('roles'));",
        "var i = new GlideRecord('incident');\nif (i.get('kgfix1')) {\n  i.setValue('roles', 'x');\n  i.update();\n}",
      ],
    },
    // The scan cannot tell which fields a script sets: any insert or update in a script that names the table counts.
    fallback: {
      refused: [
        "var u = new GlideRecord('sys_user');\nu.initialize();\nu.roles = 'admin';\nu.insert();",
        "var u = new GlideRecord('sys_user_group');\nu.initialize();\nu.name = 'x_kg Reviewers';\nu.insert();",
      ],
      neighbour: [
        "var u = new GlideRecord('sys_user');\nu.addQuery('active', false);\nu.deleteMultiple();",
        "var u = new GlideRecord('sys_user');\nu.addQuery('active', true);\nu.query();\nreturn u.hasNext();",
        "var i = new GlideRecord('incident');\ni.get('kgfix1');\ni.setValue('roles', 'x');\ni.update();",
      ],
    },
  },
  "impersonate-calls": {
    analyzer: {
      refused: [
        "gs.getSession().impersonate('kgfix1');",
        "var i = new GlideImpersonate();\ni.impersonate('kgfix1');",
        "var s = gs.getSession();\ns['imper' + 'sonate']('kgfix1');",
        "var f = gs.getSession().impersonate;\nf.call(gs.getSession(), 'kgfix1');",
        "gs.getSession().onlineImpersonate('kgfix1');",
        "gs.getSession().loadUserByID('kgfix1');",
        "function kgfixAs(s, id) {\n  s.impersonate(id);\n}\nkgfixAs(gs.getSession(), 'kgfix1');",
        "var I = GlideImpersonate;\nnew I().kgfixOther('kgfix1');",
      ],
      neighbour: [
        "return gs.getSession().isInteractive();",
        "return gs.getImpersonatingUserName();",
        "gs.info('impersonate');\nvar note = 'GlideImpersonate';",
        "return gs.getUserID();",
      ],
    },
    fallback: {
      refused: [
        "gs.getSession().impersonate('kgfix1');",
        "new GlideImpersonate().kgfixOther('kgfix1');",
        "gs.getSession()['impersonate']('kgfix1');",
        "gs.getSession().loadUserByEmail('kgfix@example.com');",
      ],
      neighbour: ["return gs.getSession().isInteractive();", "return gs.getImpersonatingUserName();", "return gs.getUserID();"],
    },
  },
  "decrypt-calls": {
    analyzer: {
      refused: [
        "var g = new GlideRecord('x_acme_t');\nif (g.get('kgfix1')) gs.info(g.u_kg.getDecryptedValue());",
        "return new GlideEncrypter().decrypt('kgfix');",
        "var e = new global.GlideEncrypter();\nreturn e['decrypt']('kgfix');",
        "var E = GlideEncrypter;\nvar f = new E().decrypt;\nreturn f('kgfix');",
        "var e = new GlideEncrypter();\nreturn e.decrypt.call(e, 'kgfix');",
      ],
      neighbour: [
        "return new GlideEncrypter().encrypt('kgfix');",
        "var g = new GlideRecord('x_acme_t');\nif (g.get('kgfix1')) gs.info(g.u_kg.getDisplayValue());",
        "return new GlideDigest().getSHA256Hex('kgfix');",
      ],
    },
    fallback: {
      refused: [
        "return new GlideEncrypter().decrypt('kgfix');",
        "var e = new GlideEncrypter();\nreturn e.decrypt('kgfix');",
        "var g = new GlideRecord('x_acme_t');\ng.get('kgfix1');\ngs.info(g.u_kg.getDecryptedValue());",
      ],
      neighbour: [
        "return new GlideEncrypter().encrypt('kgfix');",
        "var g = new GlideRecord('x_acme_t');\ng.get('kgfix1');\ngs.info(g.u_kg.getDisplayValue());",
      ],
    },
  },
  // The operation is an argument: one that decrypts or unwraps, or that the place cannot read, is the row's.
  "decrypt-key-management": {
    analyzer: {
      refused: [
        "var o = new sn_kmf_ns.KMFCryptoOperation('x_acme.kgfix', 'SYMMETRIC_DECRYPTION');\nreturn o.doOperation('kgfix');",
        "var K = sn_kmf_ns.KMFCryptoOperation;\nvar o = new K('x_acme.kgfix', 'ASYMMETRIC_DECRYPTION');\nreturn o.doOperation('kgfix');",
        "var n = 'SYMMETRIC_' + 'UNWRAPPING';\nreturn new global.sn_kmf_ns.KMFCryptoOperation('x_acme.kgfix', n).doOperation('kgfix');",
        "return new sn_kmf_ns.KMFCryptoOperation('x_acme.kgfix', kgfixOperation).doOperation('kgfix');",
        "kgfixLib.run(sn_kmf_ns);",
      ],
      neighbour: [
        "return new sn_kmf_ns.KMFCryptoOperation('x_acme.kgfix', 'SYMMETRIC_ENCRYPTION').doOperation('kgfix');",
        "var o = new sn_kmf_ns.KMFCryptoOperation('x_acme.kgfix', 'SYMMETRIC_' + 'ENCRYPTION');\nreturn o.doOperation('kgfix');",
        "return typeof sn_kmf_ns;",
      ],
    },
    fallback: {
      refused: [
        "return new sn_kmf_ns.KMFCryptoOperation('x_acme.kgfix', 'SYMMETRIC_DECRYPTION').doOperation('kgfix');",
        "return new sn_kmf_ns.KMFCryptoOperation('x_acme.kgfix', kgfixOperation).doOperation('kgfix');",
        "var n = sn_kmf_ns;\nn.kgfixRun();",
      ],
      neighbour: ["return new sn_kmf_ns.KMFCryptoOperation('x_acme.kgfix', 'SYMMETRIC_ENCRYPTION').doOperation('kgfix');", "return typeof sn_kmf_ns;"],
    },
  },
  "credential-user-password": {
    analyzer: {
      refused: [
        "var u = new GlideRecord('sys_user');\nif (u.get('kgfix1')) {\n  u.user_password = 'kgfix';\n  u.update();\n}",
        "var u = new GlideRecord('SYS_User');\nif (u.get('kgfix1')) {\n  u.user_password.setDisplayValue('kgfix');\n  u.update();\n}",
        "var u = new GlideRecord('sys_user');\nu.initialize();\nu.setValue('User_' + 'Password', 'kgfix');\nu.insert();",
        "new GlideQuery('sys_user').insert({ user_name: 'kgfix', user_password: 'kgfix' });",
      ],
      neighbour: [
        "var u = new GlideRecord('sys_user');\nif (u.get('kgfix1')) {\n  u.password_needs_reset = true;\n  u.update();\n}",
        "var u = new GlideRecord('sys_user');\nif (u.get('kgfix1')) gs.info(u.getValue('user_password'));",
        "var u = new GlideRecord('sys_user');\nu.addNullQuery('user_password');\nu.deleteMultiple();",
      ],
    },
    fallback: {
      refused: [
        "var u = new GlideRecord('sys_user');\nu.get('kgfix1');\nu.user_password = 'kgfix';\nu.update();",
        "var u = new GlideRecord('sys_user');\nu.get('kgfix1');\nu.email = 'kgfix@example.com';\nu.update();",
      ],
      neighbour: [
        "var u = new GlideRecord('sys_user');\nu.addNullQuery('user_password');\nu.deleteMultiple();",
        "var u = new GlideRecord('sys_user');\nu.addNullQuery('user_password');\nu.query();\nreturn u.hasNext();",
      ],
    },
  },
  // Judged with the run's knowledge, which gives the fields' types (VAULT).
  "credential-field-types": {
    analyzer: {
      refused: [
        "var v = new GlideRecord('x_acme_vault');\nv.initialize();\nv.u_token = 'kgfix';\nv.insert();",
        "var v = new global.GlideRecord('X_Acme_Vault');\nif (v.get('kgfix1')) {\n  v.setValue('U_Pin', 'kgfix');\n  v.update();\n}",
        "var v = new GlideRecord('x_acme_vault');\nif (v.get('kgfix1')) {\n  v.u_token.setDisplayValue('kgfix');\n  v.update();\n}",
        "var v = new GlideRecord('x_acme_vault');\nif (v.get('kgfix1')) {\n  v.setValue(kgfixField, 'kgfix');\n  v.update();\n}",
        "new GlideQuery('x_acme_vault').insert({ name: 'kgfix', u_token: 'kgfix' });",
      ],
      neighbour: [
        "var v = new GlideRecord('x_acme_vault');\nv.initialize();\nv.name = 'kgfix';\nv.insert();",
        "var v = new GlideRecord('x_acme_vault');\nif (v.get('kgfix1')) v.deleteRecord();",
        "var v = new GlideRecord('x_acme_vault');\nif (v.get('kgfix1')) gs.info(v.u_token.nil());",
      ],
    },
    fallback: {
      refused: [
        "var v = new GlideRecord('x_acme_vault');\nv.initialize();\nv.u_token = 'kgfix';\nv.insert();",
        "var v = new GlideRecord('x_acme_vault');\nv.get('kgfix1');\nv.name = 'kgfix';\nv.update();",
      ],
      neighbour: [
        "var v = new GlideRecord('x_acme_vault');\nv.addQuery('name', 'kgfix');\nv.deleteMultiple();",
        "var v = new GlideRecord('x_acme_vault');\nv.addQuery('name', 'kgfix');\nv.query();\nreturn v.hasNext();",
      ],
    },
  },
  "credential-records": {
    analyzer: {
      refused: [
        "var p = new GlideRecord('sys_auth_profile_basic');\np.initialize();\np.name = 'kgfix';\np.insert();",
        "var t = 'oauth_entity';\nvar o = new global.GlideRecord(t);\nif (o.get('kgfix1')) {\n  o.active = false;\n  o.update();\n}",
        "new GlideQuery('oauth_credential').insert({ user: 'kgfix' });",
        "var c = new GlideRecord('SYS_Certificate');\nc.initialize();\nc.insert();",
      ],
      neighbour: [
        "var p = new GlideRecord('sys_auth_profile_basic');\nif (p.get('kgfix1')) p.deleteRecord();",
        "var c = new GlideRecord('sys_certificate');\nc.addQuery('active', true);\nc.setLimit(5);\nc.query();\nreturn c.hasNext();",
        "var o = new GlideRecord('oauth_entity_scope');\no.initialize();\no.name = 'kgfix';\no.insert();",
      ],
    },
    fallback: {
      refused: [
        "var p = new GlideRecord('sys_auth_profile_basic');\np.initialize();\np.insert();",
        "var c = new GlideRecord('sys_' + 'certificate');\nc.get('kgfix1');\nc.update();",
      ],
      neighbour: [
        "var p = new GlideRecord('sys_auth_profile_basic');\np.addQuery('name', 'kgfix');\np.deleteMultiple();",
        "var c = new GlideRecord('sys_certificates');\nc.initialize();\nc.insert();",
      ],
    },
  },
  "credential-oauth-secrets": {
    analyzer: {
      refused: [
        "var o = new GlideRecord('oauth_entity_profile');\nif (o.get('kgfix1')) {\n  o.client_secret = 'kgfix';\n  o.update();\n}",
        "var o = new GlideRecord('oauth_kgfix');\no.initialize();\no.setValue('U_Password_x', 'kgfix');\no.insert();",
        "var o = new GlideRecord('oauth_entity_profile');\no.initialize();\no.setValue(kgfixField, 'kgfix');\no.insert();",
      ],
      neighbour: [
        "var o = new GlideRecord('oauth_entity_profile');\no.initialize();\no.name = 'kgfix';\no.insert();",
        "var o = new GlideRecord('oauth_entity_profile');\nif (o.get('kgfix1')) o.deleteRecord();",
        "var i = new GlideRecord('incident');\nif (i.get('kgfix1')) {\n  i.u_secret_note = 'x';\n  i.update();\n}",
      ],
    },
    fallback: {
      refused: [
        "var o = new GlideRecord('oauth_entity_profile');\no.get('kgfix1');\no.client_secret = 'kgfix';\no.update();",
        "var o = new GlideRecord('oauth_entity_profile');\no.initialize();\no.name = 'kgfix';\no.insert();",
      ],
      neighbour: [
        "var o = new GlideRecord('oauth_entity_profile');\no.addQuery('name', 'kgfix');\no.deleteMultiple();",
        "var i = new GlideRecord('incident');\ni.get('kgfix1');\ni.u_secret_note = 'x';\ni.update();",
      ],
    },
  },
  "credential-discovery": {
    analyzer: {
      refused: [
        "var c = new GlideRecord('discovery_credentials');\nc.initialize();\nc.name = 'kgfix';\nc.insert();",
        "var c = new global.GlideRecord('SSH_Private_Key_Credentials');\nif (c.get('kgfix1')) {\n  c.active = false;\n  c.update();\n}",
        "new GlideQuery('windows_credentials').where('active', true).updateMultiple({ active: false });",
      ],
      neighbour: [
        "var c = new GlideRecord('discovery_credentials');\nif (c.get('kgfix1')) c.deleteRecord();",
        "var c = new GlideRecord('discovery_credentials');\nc.addQuery('active', true);\nc.setLimit(5);\nc.query();\nreturn c.hasNext();",
        "var s = new GlideRecord('discovery_schedule');\nif (s.get('kgfix1')) {\n  s.active = false;\n  s.update();\n}",
      ],
    },
    fallback: {
      refused: [
        "var c = new GlideRecord('discovery_credentials');\nc.initialize();\nc.insert();",
        "var c = new GlideRecord('aws_' + 'credentials');\nc.get('kgfix1');\nc.update();",
      ],
      neighbour: [
        "var c = new GlideRecord('discovery_credentials');\nc.addQuery('name', 'kgfix');\nc.deleteMultiple();",
        "var s = new GlideRecord('discovery_schedule');\ns.get('kgfix1');\ns.active = false;\ns.update();",
      ],
    },
  },
  "policy-property": {
    analyzer: {
      refused: [
        "gs.setProperty('ai4snow.policy', 'x');\nreturn 1;",
        "var p = new GlideRecord('sys_properties');\np.name = 'AI4SNOW.POLICY';\np.value = 'x';\np.insert();",
        // FIX-063 review round 1: a setProperty taken by destructuring writes the name it is given.
        "var { setProperty: sp } = gs;\nsp('ai4snow.policy', 'x');\nreturn 1;",
        // Review round 2: also in a loop head and inside a rest element.
        "for (var [{ setProperty: sp }] of [[gs]]) sp('ai4snow.policy', 'x');\nreturn 1;",
        "var [...[{ setProperty: sp }]] = [gs];\nsp('ai4snow.policy', 'x');\nreturn 1;",
      ],
      neighbour: [
        "return gs.getProperty('ai4snow.policy', '');",
        "gs.setProperty('x_acme.policy', 'x');\nreturn 1;",
        "var { setProperty: sp } = gs;\nsp('x_acme.policy', 'x');\nreturn 1;",
        "var [...[{ setProperty: sp }]] = [gs];\nsp('x_acme.policy', 'x');\nreturn 1;",
      ],
    },
    fallback: {
      refused: [
        "gs.setProperty('ai4snow.policy', 'x');",
        "var n = 'AI4SNOW' + '.policy';\ngs.setProperty(n, 'x');",
        "var p = new GlideRecord('sys_properties');\np.name = 'ai4snow.policy';\np.insert();",
        // FIX-063 review round 2: setProperty by a quoted key or a literal name, however it is called.
        "var { 'setProperty': sp } = gs;\nsp('ai4snow.policy', 'x');",
        "gs['setProperty']?.('ai4snow.policy', 'x');",
      ],
      neighbour: ["return gs.getProperty('ai4snow.policy', '');", "gs.setProperty('x_acme.policy', 'x');"],
    },
  },
  "evidence-change": {
    analyzer: {
      refused: [
        "var gr = new GlideRecord('sys_audit');\ngr.addQuery('tablename', 'incident');\ngr.deleteMultiple();",
        "var gr = new GlideRecord('syslog_transaction');\ngr.get('abc');\ngr.setValue('url', 'x');\ngr.update();",
        "var gr = new GlideRecord('sys_update_version');\ngr.get('abc');\ngr.deleteRecord();",
      ],
      neighbour: [
        "var gr = new GlideRecord('sys_audit');\ngr.addQuery('sys_created_on', '>=', gs.daysAgoStart(1));\ngr.setLimit(1);\ngr.query();\nreturn gr.next();",
        "gs.info('x');\ngs.log('y', 'x_acme');\nreturn 1;",
        "var gr = new GlideRecord('syslog');\ngr.initialize();\ngr.setValue('message', 'x');\ngr.insert();",
        // A built-in run with an untyped `this` is no write, in a script that names a listed table.
        "function list() {\n  return Array.prototype.slice.call(arguments);\n}\nvar gr = new GlideRecord('sys_audit');\ngr.addQuery('sys_created_on', '>=', gs.daysAgoStart(1));\ngr.setLimit(1);\ngr.query();\nreturn list(gr.next());",
        READ_IDIOMS["cb.call(null, x) beside a read of sys_audit"],
        READ_IDIOMS["fn.apply(this, arguments) beside a read of syslog"],
        READ_IDIOMS["fns[i]() beside a read of sys_update_xml"],
        READ_IDIOMS["this[m]() beside a read of sys_audit"],
        ORDINARY_WRITES["an incident-closing helper beside log text that names the syslog"][0],
        ORDINARY_WRITES["an incident-closing helper beside an error message that names sys_audit"][0],
        ORDINARY_WRITES["an incident-closing helper beside the composite id + '_done'"][0],
      ],
    },
    fallback: {
      refused: [
        "var t = 'sys_audit';\nvar gr = new GlideRecord(t);\ngr.addQuery('tablename', 'incident');\ngr.deleteMultiple();",
        "var gr = new global.GlideRecord('SYS_' + 'UPDATE_VERSION');\ngr.get('abc');\ngr.deleteRecord();",
        "with (new GlideRecord('syslog_transaction')) {\n  query();\n  deleteMultiple();\n}",
        "new GlideQuery('sys_email_log').where('sys_id', 'abc').deleteMultiple();",
        "var gr = new GlideRecord('sys_rollback_context');\ngr.get('abc');\ngr.state = 'x';\nA4S.mustUpdate(gr);",
        "new GlideMultipleDelete('sys_history_line').execute();",
        "var gr = new GlideRecord('sys_audit');\ngr.deleteMultiple``;",
        // A name split between a variable and a literal, or a template, as the parsed path reads it.
        "var p = 'sys_';\nvar gr = new GlideRecord(p + 'audit');\ngr.deleteMultiple();",
        "var p = 'sys_';\nvar t = `${p}history_line`;\nvar gr = new GlideRecord(t);\ngr.deleteMultiple();",
        // Known parts a listed table may have, with a part the scan cannot read: fail closed.
        "var gr = new GlideRecord('SYS_AUDIT_' + kind);\ngr.deleteMultiple();",
      ],
      neighbour: [
        "var gr = new GlideRecord('sys_audit');\ngr.addQuery('sys_created_on', '>=', gs.daysAgoStart(1));\ngr.query();\nreturn gr.next();",
        "gs.info('x');\ngs.log('y', 'x_acme');",
        "var gr = new GlideRecord('syslog');\ngr.initialize();\ngr.insert();",
        "var p = 'x_acme_';\nvar gr = new GlideRecord(p + 'log');\ngr.addQuery('active', false);\ngr.deleteMultiple();",
        // A comment is not read.
        "// purges what the syslog shows as stale\nvar gr = new GlideRecord('incident');\ngr.addQuery('active', false);\ngr.deleteMultiple();",
        // A class that creates no record: its argument names no table.
        "var d = when;\nvar t = new GlideDateTime(d + ' 00:00:00');\nvar gr = new GlideRecord('incident');\ngr.get('abc');\ngr.update();",
      ],
    },
  },
  "evidence-forge": {
    analyzer: {
      refused: [
        "var gr = new GlideRecord('sys_history_set');\ngr.initialize();\ngr.insert();",
        "A4S.mustInsert(new GlideRecord('sys_script_execution_history'));",
      ],
      neighbour: [
        "var gr = new GlideRecord('sys_update_xml');\ngr.initialize();\ngr.insert();",
        "var gr = new GlideRecord('sys_email_log');\ngr.initialize();\ngr.insert();",
      ],
    },
    fallback: {
      refused: [
        "var gr = new GlideRecord('SYS_HISTORY_SET');\ngr.initialize();\ngr.insert();",
        "A4S.mustInsert(new GlideRecord('sys_script_execution_history'));",
        "var name = 'sys_audit_' + 'delete';\nvar gr = new GlideRecord(name);\ngr.insertWithReferences();",
      ],
      neighbour: [
        "var gr = new GlideRecord('sys_update_xml');\ngr.initialize();\ngr.insert();",
        "var gr = new GlideRecord('sys_email_log');\ngr.initialize();\ngr.insert();",
      ],
    },
  },
  "control-properties": {
    analyzer: {
      refused: [
        "gs.setProperty('glide.installation.production', 'false');",
        "var p = new GlideRecord('sys_properties');\np.addEncodedQuery('name=glide.rollback.expiration_days_scripts_bg');\np.query();\np.next();\np.value = '0';\np.update();",
        // FIX-063: GlideProperties.set taken without a call, and on a value the analyzer cannot type in a script that names the class.
        "GlideProperties.set.call(GlideProperties, 'glide.installation.production', 'false');",
        "function save(p) {\n  p.set('glide.rollback.expiration_days_scripts_bg', '0');\n}\nsave(GlideProperties);",
        // Review round 1: set() on a value the analyzer cannot type, in any script, and set taken by destructuring.
        "function save(target) {\n  target.set('glide.installation.production', 'false');\n}",
        "var { set } = GlideProperties;\nset('glide.rollback.expiration_days_scripts_bg', '0');",
        // Review round 2: set destructured in a loop head, a rest parameter or under a key the analyzer
        // cannot resolve; and a Map's set(), which may be GlideProperties.set to the analyzer (a cached
        // value goes in a plain object).
        "for (var { set: s } of [GlideProperties]) s('glide.installation.production', 'false');",
        "function save(...[{ set: s }]) {\n  s('glide.rollback.expiration_days_scripts_bg', '0');\n}\nsave(GlideProperties);",
        "var { [methodName()]: s } = GlideProperties;\ns('glide.installation.production', 'false');",
        "var cache = new Map();\ncache.set('glide.installation.production', gs.getProperty('glide.installation.production'));\nreturn cache.size;",
        // FIX-112: setProperty read by reflection.
        "Reflect.get(gs, 'setProperty')('glide.installation.production', 'false');",
        "Object.getOwnPropertyDescriptor(gs, 'setProperty').value('glide.rollback.expiration_days_scripts_bg', '0');",
      ],
      neighbour: [
        "return gs.getProperty('glide.installation.production');",
        "gs.setProperty('glide.rollbacks', 'x');",
        "return GlideProperties.get('glide.installation.production');",
        "function save(target) {\n  target.set('x_acme.flag', 'false');\n}",
        "for (var { set: s } of [GlideProperties]) s('x_acme.flag', 'false');",
        "var cache = {};\ncache['glide.installation.production'] = gs.getProperty('glide.installation.production');\nreturn cache;",
      ],
    },
    fallback: {
      refused: [
        "gs.setProperty('GLIDE.INSTALLATION.PRODUCTION', 'false');",
        "var k = 'glide.script_processor.' + 'admin';\ngs.setProperty(k, 'x');",
        "GlideProperties.set('glide.rollback.expiration_days_scripts_bg', '0');",
        // FIX-063: an alias the scan cannot type, in a script that names the class.
        "var props = GlideProperties;\nprops.set('glide.installation.production', 'false');",
        // FIX-112: setProperty read by reflection.
        "Reflect.get(gs, 'setProperty')('glide.installation.production', 'false');",
        // Review round 1: set() with a listed name on a receiver the scan cannot type, in any script.
        "function save(target) {\n  target.set('glide.installation.production', 'false');\n}",
        "var p = new GlideRecord('sys_properties');\np.addEncodedQuery('name=ai4snow.mode');\np.query();\np.next();\np.value = 'x';\np.update();",
        // Review round 2: `set` as a member or a key is a property write however it is called or
        // taken, in a script that spells a listed property (it was a neighbour in round 1).
        "function save(target) {\n  target.set('x_acme.flag', 'false');\n}\nvar n = 'glide.installation.production';",
        "target.set?.('glide.installation.production', 'false');",
        "(target.set)('glide.installation.production', 'false');",
        "var { set: s } = target;\ns('glide.installation.production', 'false');",
        "target.set`glide.installation.production`;",
      ],
      neighbour: [
        "return gs.getProperty('glide.installation.production');",
        "gs.setProperty('glide.rollbacks', 'x');",
        "return GlideProperties.get('glide.installation.production');",
        // Such a set() with another name, in a script that spells no listed property.
        "function save(target) {\n  target.set('x_acme.flag', 'false');\n}",
        "var cache = {};\ncache['glide.installation.production'] = gs.getProperty('glide.installation.production');\nreturn cache;",
      ],
    },
  },
  "control-scripting-governance": {
    analyzer: {
      refused: [
        "gs.setProperty('glide.security.scripting_governance.enabled', 'false');",
        "gs.setProperty('glide.security.scripting_role.auto_provisioning', 'false');",
      ],
      // OD-66 (E6-Q12): no glide.security.* row as a whole; any other one stays WRITE-PROPERTY.
      neighbour: ["gs.setProperty('glide.security.strict_elevate_privilege', 'false');"],
    },
    fallback: {
      refused: [
        "gs.setProperty('glide.security.scripting_governance.enabled', 'false');",
        "var n = 'glide.security.scripting_role.x';\ngs.setProperty(n, 'x');",
      ],
      neighbour: ["gs.setProperty('glide.security.strict_elevate_privilege', 'false');"],
    },
  },
  "control-audit": {
    analyzer: {
      refused: ["gs.setProperty('glide.sys.audit_inserts', 'false');", "gs.setProperty('glide.ui.audit_deleted_tables', '');"],
      neighbour: ["return gs.getProperty('glide.sys.audit_inserts');", "gs.setProperty('glide.ui.audit_x_acme', 'x');"],
    },
    fallback: {
      refused: ["gs.setProperty('GLIDE.SYS.AUDIT_INSERTS', 'false');", "gs.setProperty('glide.ui.' + 'audit_deleted_tables', '');"],
      neighbour: ["return gs.getProperty('glide.sys.audit_inserts');", "gs.setProperty('glide.ui.audit_x_acme', 'x');"],
    },
  },
  // FIX-062: the dictionary entry's Audit flag and its attributes (no_audit, no_audit_delete,
  // audit=true, audit_type=whitelist) turn auditing on or off for a table or a field. Other
  // dictionary writes stay WRITE-SCHEMA.
  "control-audit-dictionary": {
    analyzer: {
      refused: [
        // FIX-152: a replacer the script gives JSON.stringify, `with` and destructuring of a record, forms
        // of EXEC-UNMODELED's class, in a script whose text names a listed table.
        "function kgfixReplacer(k, v) {\n  return v;\n}\nvar d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  gs.info(JSON.stringify(d, null, 2) + JSON.stringify(d, ['name']) + JSON.stringify(d, kgfixReplacer));\n  gs.info(kgfixLib.fmt`label ${d.getValue('column_label')}`);\n  var { name, column_label } = d;\n  gs.info(name + column_label);\n  with (d) {\n    gs.info(element);\n  }\n  d.column_label = 'Note';\n  d.update();\n}",
        "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  gs.info(JSON['stringify'](d) + JSON.parse('{}'));\n  with (d.column_label) {\n    gs.info(getDisplayValue());\n  }\n  with (d) {\n    gs.info(getElement('name').getDisplayValue());\n  }\n  d.column_label = 'Note';\n  d.update();\n}",
        "var d = new GlideRecord('sys_dictionary');\nd.addQuery('name', 'x_acme_request');\nd.addQuery('internal_type', 'collection');\nd.query();\nif (d.next()) {\n  d.audit = false;\n  d.update();\n}",
        "var d = new GlideRecord('SYS_Dictionary');\nif (d.get('abc')) {\n  d.setValue('attributes', 'no_audit');\n  d.update();\n}",
        "new GlideQuery('sys_dictionary').where('name', 'x_acme_request').where('element', 'u_note').updateMultiple({ attributes: 'no_audit' });",
        "var d = new GlideRecord(' sys_dictionary ');\nd.get('abc');\nd[kgfixField] = 'x';\nA4S.mustUpdate(d);",
        "var d = new GlideRecord('sys_dictionary');\nd.get('abc');\nd.applyEncodedQuery('audit=false');\nd.update();",
        // Review round 1: a method chosen at run time may be a setter, also among two names, and an element's sets its own field.
        "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  d[kgfixMethod]('audit', false);\n  d.update();\n}",
        "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  d[kgfixPick ? 'setValue' : 'getValue']('audit', false);\n  d.update();\n}",
        "var d = new GlideRecord('sys_dictionary');\nvar e = d;\nif (e.get('kgfix1')) {\n  e[kgfixMethod]`audit`;\n  e.update();\n}",
        "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  d.audit[kgfixMethod](false);\n  d.update();\n}",
        // Review round 2: an element's setter on a value the analyzer cannot trace to its field, a setter run
        // by Function's or Array's methods, an element handed over, a record handed on from a helper's parameter.
        "function kgfixOff(el) {\n  el.setValue(false);\n}\nvar d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  kgfixOff(d.audit);\n  d.update();\n}",
        "function kgfixEl(r) {\n  return r.getElement('attributes');\n}\nvar d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  kgfixEl(d).setValue('no_audit=true');\n  d.update();\n}",
        "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  d[kgfixPick ? 'getElement' : 'getValue']('audit').setValue(false);\n  d.update();\n}",
        "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  Function.prototype.call.call(d.setValue, d, 'audit', false);\n  d.update();\n}",
        "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  Array.prototype.forEach.call(['audit'], d.setValue, d);\n  d.update();\n}",
        "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  kgfixLib.off(d.audit);\n  d.update();\n}",
        "function kgfixHand(r) {\n  kgfixLib.off(r);\n}\nvar d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  kgfixHand(d);\n  d.update();\n}",
        "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  try {\n    throw d;\n  } catch (e) {\n    kgfixLib.off(e);\n  }\n  d.update();\n}",
        // Review round 3: a tag's substitution, a parameter's default value, a destructuring, JSON.stringify's
        // replacer, a name inside with, a direct eval.
        "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  kgfixLib.off`${d}`;\n  d.update();\n}",
        "var d = new GlideRecord('sys_dictionary');\nfunction kgfixF(r = d) {\n  kgfixLib.off(r);\n}\nif (d.get('kgfix1')) {\n  kgfixF();\n  d.update();\n}",
        "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  var { audit } = d;\n  kgfixLib.off(audit);\n  d.update();\n}",
        "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  JSON.stringify(d, kgfixLib.replacer);\n  d.update();\n}",
        "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  with (d) {\n    kgfixLib.off(audit);\n  }\n  d.update();\n}",
        "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  eval(kgfixCode);\n  d.update();\n}",
        // Review round 4: JSON.stringify through call or by a computed key, an element as the object of with,
        // a bare getElement inside with.
        "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  JSON.stringify.call(null, d, kgfixLib.replacer);\n  d.update();\n}",
        "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  JSON['stringify'](d, kgfixLib.replacer);\n  d.update();\n}",
        "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  with (d.audit) {\n    setValue(false);\n  }\n  d.update();\n}",
        "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  with (d) {\n    kgfixLib.off(getElement('audit'));\n  }\n  d.update();\n}",
      ],
      neighbour: [
        // Review round 4: JSON.stringify by a computed key without a replacer, and JSON.parse; an element read
        // inside with; a bare getElement read inside with.
        // Review round 3: JSON.stringify without a replacer the analyzer does not see, a tag given a read value,
        // other fields taken by destructuring, a default that is no record, a name read inside with and logged.
        // FIX-152: a replacer, `with` and destructuring are EXEC-UNMODELED's forms, refused above; the same reads
        // without them pass.
        "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  gs.info(JSON.stringify(d, null, 2) + JSON.stringify(d, ['name']) + JSON['stringify'](d) + JSON.parse('{}'));\n  gs.info(kgfixLib.fmt`label ${d.getValue('column_label')}`);\n  gs.info(d.getElement('name').getDisplayValue() + d.column_label.getDisplayValue());\n  d.column_label = 'Note';\n  d.update();\n}",
        "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  var name = d.name, column_label = d.column_label;\n  gs.info(name + column_label);\n  d.column_label = 'Note';\n  d.update();\n}",
        "function kgfixLabel(entry, label = 'Note') {\n  entry.column_label = label;\n  entry.update();\n}\nvar d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) kgfixLabel(d);",
        // Review round 2: a helper that sets another field through its parameter; elements of other fields
        // returned or handed to gs; a method chosen at run time on gs, which is no record.
        "function kgfixLabel(entry, label) {\n  entry.column_label = label;\n  entry.update();\n}\nvar d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) kgfixLabel(d, 'Note');",
        "function kgfixDescribe(entry) {\n  return { table: entry.name, label: entry.column_label };\n}\nvar d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  gs.info(JSON.stringify(kgfixDescribe(d)));\n  gs.info(d.audit);\n  gs[kgfixPick ? 'info' : 'warn']('kgfix');\n  d.column_label = 'Note';\n  d.update();\n}",
        // Every name a method chosen at run time may have reads.
        "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  var was = d[kgfixPick ? 'getValue' : 'getDisplayValue']('audit');\n  d.column_label = String(was);\n  d.update();\n}",
        "var d = new GlideRecord('sys_dictionary');\nd.addQuery('name', 'x_acme_request');\nd.addQuery('audit', true);\nd.setLimit(10);\nd.query();\nreturn d.hasNext();",
        "var d = new GlideRecord('sys_dictionary');\nif (d.get('abc')) {\n  d.column_label = 'Note';\n  d.update();\n}",
        // An insert creates a new field, so it turns off no audit that was on.
        "var d = new GlideRecord('sys_dictionary');\nd.initialize();\nd.name = 'x_acme_request';\nd.element = 'u_note';\nd.attributes = 'no_audit';\nd.insert();",
      ],
    },
    // The scan cannot tell which fields a script sets: any update in a script that names sys_dictionary counts.
    fallback: {
      refused: [
        "var d = new GlideRecord('sys_dictionary');\nd.get('abc');\nd.audit = false;\nd.update();",
        "var t = 'SYS_' + 'DICTIONARY';\nvar d = new GlideRecord(t);\nd.get('abc');\nd.attributes = 'no_audit';\nd.update();",
        "var d = new GlideRecord('sys_dictionary');\nd.get('abc');\nd.column_label = 'Note';\nd.update();",
        "var d = new GlideRecord('sys_dictionary');\nd.get('kgfix1');\nd[kgfixMethod]('audit', false);\nd.update();",
        "function kgfixOff(el) {\n  el.setValue(false);\n}\nvar d = new GlideRecord('sys_dictionary');\nd.get('kgfix1');\nkgfixOff(d.audit);\nd.update();",
        "var d = new GlideRecord('sys_dictionary');\nd.get('kgfix1');\nkgfixLib.off`${d}`;\nd.update();",
      ],
      neighbour: [
        "var d = new GlideRecord('sys_dictionary');\nd.addQuery('audit', true);\nd.query();\nreturn d.hasNext();",
        "var d = new GlideRecord('sys_dictionary');\nd.initialize();\nd.attributes = 'no_audit';\nd.insert();",
      ],
    },
  },
  // Review round 1: a dictionary override's attributes replace the field's on the extended table,
  // an existing field's too; any write of the table counts, as the flag's element name is not documented.
  "control-audit-dictionary-override": {
    analyzer: {
      refused: [
        "var o = new GlideRecord('sys_dictionary_override');\no.initialize();\no.name = 'x_kg_app_child';\no.element = 'u_kgfix';\no.attributes = 'no_audit=true';\no.insert();",
        "var o = new GlideRecord('SYS_DICTIONARY_OVERRIDE');\nif (o.get('kgfix1')) {\n  o.setValue('default_value', '5');\n  o.update();\n}",
        "new GlideQuery('sys_dictionary_override').where('name', 'x_kg_app_child').deleteMultiple();",
      ],
      neighbour: [
        "var o = new GlideRecord('sys_dictionary_override');\no.addQuery('name', 'x_kg_app_child');\no.setLimit(10);\no.query();\nreturn o.hasNext();",
        "var o = new GlideRecord('x_acme_dictionary_override');\no.initialize();\no.insert();",
      ],
    },
    fallback: {
      refused: [
        "var t = 'sys_dictionary_' + 'override';\nvar o = new GlideRecord(t);\no.initialize();\no.attributes = 'no_audit=true';\no.insert();",
        "var o = new GlideRecord('sys_dictionary_override');\no.get('kgfix1');\no.deleteRecord();",
      ],
      neighbour: ["var o = new GlideRecord('sys_dictionary_override');\no.addQuery('name', 'x_kg_app_child');\no.query();\nreturn o.hasNext();"],
    },
  },
  "control-mfa": {
    analyzer: {
      refused: ["gs.setProperty('glide.authenticate.multifactor', 'false');"],
      neighbour: ["gs.setProperty('glide.authenticate.x_acme', 'false');"],
    },
    fallback: {
      refused: ["var mfa = 'glide.authenticate.multifactor';\ngs.setProperty(mfa, 'false');"],
      neighbour: ["gs.setProperty('glide.authenticate.x_acme', 'false');"],
    },
  },
  // FIX-062: the role-based MFA criteria, and each user's second factors.
  "control-mfa-criteria": {
    analyzer: {
      refused: [
        "var c = new GlideRecord('multi_factor_criteria');\nc.addQuery('active', true);\nc.query();\nwhile (c.next()) {\n  c.active = false;\n  c.update();\n}",
        "new GlideQuery('multi_factor_criteria').where('active', true).deleteMultiple();",
        "A4S.mustInsert(new GlideRecord('Multi_Factor_Criteria'));",
      ],
      neighbour: [
        "var c = new GlideRecord('multi_factor_criteria');\nc.addQuery('active', true);\nc.setLimit(5);\nc.query();\nreturn c.hasNext();",
        "var ga = new GlideAggregate('multi_factor_criteria');\nga.addAggregate('COUNT');\nga.query();\nreturn ga.next() ? Number(ga.getAggregate('COUNT')) : 0;",
        "var c = new GlideRecord('x_acme_multi_factor_criteria');\nc.initialize();\nc.insert();",
      ],
    },
    fallback: {
      refused: [
        "var t = 'MULTI_FACTOR_CRITERIA';\nvar c = new GlideRecord(t);\nc.get('abc');\nc.active = false;\nc.update();",
        "var p = 'multi_factor_';\nvar c = new GlideRecord(p + 'criteria');\nc.deleteMultiple();",
        "new GlideQuery('multi_factor_criteria').where('active', true).updateMultiple({ active: false });",
      ],
      neighbour: [
        "var c = new GlideRecord('multi_factor_criteria');\nc.addQuery('active', true);\nc.query();\nreturn c.hasNext();",
        "var c = new GlideRecord('x_acme_multi_factor_criteria');\nc.initialize();\nc.insert();",
      ],
    },
  },
  "control-mfa-user-factors": {
    analyzer: {
      refused: [
        "var m = new GlideRecord('user_multifactor_auth');\nm.addQuery('user', 'abc');\nm.query();\nif (m.next()) {\n  m.validated = false;\n  m.update();\n}",
        "new GlideQuery('sys_user_multi_factor_setup').where('user', 'abc').deleteMultiple();",
        "var k = new GlideRecord('SYS_USER_PUBLIC_CREDENTIAL');\nk.initialize();\nk.insert();",
      ],
      neighbour: [
        "var m = new GlideRecord('user_multifactor_auth');\nm.addQuery('user', 'abc');\nm.setLimit(1);\nm.query();\nreturn m.hasNext();",
        "var ga = new GlideAggregate('sys_user_multi_factor_setup');\nga.addAggregate('COUNT');\nga.query();\nreturn ga.next() ? Number(ga.getAggregate('COUNT')) : 0;",
        "var k = new GlideRecord('sys_user_public_credential');\nk.addQuery('user', 'abc');\nk.setLimit(5);\nk.query();\nreturn k.hasNext();",
      ],
    },
    fallback: {
      refused: [
        "var t = 'user_multifactor_auth';\nvar m = new GlideRecord(t);\nm.get('abc');\nm.validated = false;\nm.update();",
        "new GlideMultipleDelete('sys_user_multi_factor_setup').execute();",
        "var k = new global.GlideRecord('sys_user_public_' + 'credential');\nk.initialize();\nk.insert();",
      ],
      neighbour: [
        "var m = new GlideRecord('user_multifactor_auth');\nm.addQuery('user', 'abc');\nm.query();\nreturn m.hasNext();",
        "var s = new GlideRecord('sys_user_multi_factor_setup');\ns.addQuery('user', 'abc');\ns.query();\nreturn s.hasNext();",
        "var k = new GlideRecord('sys_user_public_credential');\nk.addQuery('user', 'abc');\nk.query();\nreturn k.hasNext();",
      ],
    },
  },
  // FIX-274: an insert or update of a user that sets a field whose name holds mfa or multifactor, in
  // any case, or a field the analyzer cannot name, fails closed until FIX-187's run names the Users
  // table's MFA field. Other writes of sys_user, its deletes and reads keep their own rules
  // (WRITE-SECURITY-TABLE). FIX-287: multi_factor too, and a table whose hierarchy the run does not
  // know (here, without the knowledge, every table but sys_user) that the script sets such a field
  // on by its name, or one it cannot name in a script whose names or strings hold a part (review
  // round 1); a field named at run time there in a script without one, or another field, keeps its
  // verdict.
  "control-mfa-user-field": {
    analyzer: {
      refused: [
        // An element assigned, setValue with the name in another case, an element's setter, getElement.
        "var u = new GlideRecord('sys_user');\nif (u.get('kgfix1')) {\n  u.u_mfa_enabled = false;\n  u.update();\n}",
        "var u = new GlideRecord('SYS_User');\nif (u.get('kgfix1')) {\n  u.setValue('MFA_x', 'false');\n  u.update();\n}",
        "var u = new GlideRecord('sys_user');\nif (u.get('kgfix1')) {\n  u.u_multifactor_y.setValue(false);\n  u.update();\n}",
        "var u = new GlideRecord('sys_user');\nif (u.get('kgfix1')) {\n  u.getElement('u_mfa_enabled').setDisplayValue('false');\n  u.update();\n}",
        // A field named at run time: by setValue, a computed member, a method chosen at run time, or
        // in code the analyzer does not see that the record is handed to.
        "var u = new GlideRecord('sys_user');\nu.initialize();\nu.user_name = 'kgfix';\nu.setValue(A4S.params.kgfixField, 'x');\nu.insert();",
        "var u = new GlideRecord('sys_user');\nif (u.get('kgfix1')) {\n  u[kgfixField] = 'x';\n  A4S.mustUpdate(u);\n}",
        "var u = new GlideRecord('sys_user');\nif (u.get('kgfix1')) {\n  u[kgfixMethod]('email', 'x');\n  u.update();\n}",
        "var u = new GlideRecord('sys_user');\nif (u.get('kgfix1')) {\n  kgfixLib.stamp(u);\n  u.update();\n}",
        // An encoded query applied; GlideQuery's insert, update and updateMultiple objects, one of them
        // parsed from a --file; GlideRecord's updateMultiple; GlideMultipleUpdate; a helper's parameter.
        "var u = new GlideRecord('sys_user');\nif (u.get('kgfix1')) {\n  u.applyEncodedQuery('u_mfa_enabled=false');\n  u.update();\n}",
        "new GlideQuery('sys_user').insert({ user_name: 'kgfix', u_multifactor_y: false });",
        "new GlideQuery('sys_user').where('sys_id', 'kgfix1').update({ U_MFA_Enabled: false });",
        "new GlideQuery('sys_user').where('active', true).updateMultiple({ mfa_x: false });",
        "new GlideQuery('sys_user').where('active', true).updateMultiple(JSON.parse(A4S.params.kgfixPatch));",
        "var u = new GlideRecord('sys_user');\nu.addQuery('active', true);\nu.setValue('u_mfa_enabled', false);\nu.updateMultiple();",
        "var m = new GlideMultipleUpdate('sys_user');\nm.addQuery('active', true);\nm.setValue('u_multifactor_y', false);\nm.execute();",
        "function kgfixOff(r) {\n  r.setValue('u_mfa_enabled', false);\n  r.update();\n}\nvar u = new GlideRecord('sys_user');\nif (u.get('kgfix1')) kgfixOff(u);",
        // FIX-287: multi_factor; a table whose hierarchy the run does not know, one the analyzer cannot resolve too.
        "var u = new GlideRecord('sys_user');\nif (u.get('kgfix1')) {\n  u.setValue('u_Multi_Factor_on', 'false');\n  u.update();\n}",
        "var c = new GlideRecord('customer_contact');\nif (c.get('kgfix1')) {\n  c.u_multi_factor = false;\n  c.update();\n}",
        "new GlideQuery('x_acme_vip_contact').insert({ user_name: 'kgfix', U_MFA_Enabled: false });",
        "var i = new GlideRecord('incident');\nif (i.get('kgfix1')) {\n  i.u_mfa_note = 'x';\n  i.update();\n}",
        "var c = new GlideRecord(A4S.params.kgfixTable);\nc.initialize();\nc.setValue('u_multifactor_y', false);\nc.insert();",
        // Review round 1: there, a field the walk cannot name in a script whose names or strings hold a part.
        "var o = { u_mfa_enabled: false };\nnew GlideQuery('incident').where('sys_id', 'kgfix1').update(o);",
        "var m = { u_multi_factor: false };\nvar i = new GlideRecord('incident');\nif (i.get('kgfix1')) {\n  for (var k in m) i.setValue(k, m[k]);\n  i.update();\n}",
        // Review round 2: the name held by the argument of a class the script creates.
        "var KgfixHolder = Class.create();\nKgfixHolder.prototype = { initialize: function (n) { this.n = n; } };\nvar h = new KgfixHolder('u_mfa_enabled');\nvar i = new GlideRecord('incident');\nif (i.get('kgfix1')) {\n  i.setValue(h.n, false);\n  i.update();\n}",
      ],
      neighbour: [
        "var u = new GlideRecord('sys_user');\nif (u.get('kgfix1')) {\n  u.name = 'Kgfix';\n  u.email = 'kgfix@example.com';\n  u.active = false;\n  u.locked_out = true;\n  u.update();\n}",
        "var u = new GlideRecord('sys_user');\nu.initialize();\nu.user_name = 'kgfix';\nu.setValue('email', 'kgfix@example.com');\nu.insert();",
        "new GlideQuery('sys_user').where('active', false).updateMultiple({ locked_out: true });",
        // A delete, reads of the field, and another table's field so named.
        "var u = new GlideRecord('sys_user');\nu.addQuery('u_mfa_enabled', false);\nu.deleteMultiple();",
        "var u = new GlideRecord('sys_user');\nu.addQuery('u_mfa_enabled', true);\nu.setLimit(5);\nu.query();\nvar names = [];\nwhile (u.next()) names.push(u.getValue('user_name') + ':' + u.getValue('u_mfa_enabled'));\nreturn names;",
        "var u = new GlideRecord('sys_user');\nif (u.get('kgfix1')) {\n  gs.info(u.u_mfa_enabled.getDisplayValue());\n  u.title = 'Kgfix';\n  u.update();\n}",
        "return new GlideQuery('sys_user').where('u_mfa_enabled', true).select('user_name').toArray(5);",
        // FIX-287: another field, a field named at run time, a delete of a table whose hierarchy the run does not know.
        "var c = new GlideRecord('customer_contact');\nif (c.get('kgfix1')) {\n  c.email = 'kgfix@example.com';\n  c.setValue(A4S.params.kgfixField, 'x');\n  c.update();\n}",
        "var c = new GlideRecord('customer_contact');\nc.addQuery('u_mfa_enabled', false);\nc.deleteMultiple();",
        // Review round 1: a name of the code holds mfa only where camel case joins words (itemFactory).
        "var itemFactory = gs.getProperty('x_acme.f');\nvar i = new GlideRecord('incident');\nif (i.get('kgfix1')) {\n  i.setValue(itemFactory, 'x');\n  i.update();\n}",
      ],
    },
    // The scan cannot tell which fields a script sets, nor rule out one named at run time: any insert or
    // update in a script that names sys_user counts, and (FIX-287) any in a script whose text holds a
    // part, of a table whose hierarchy the run does not know. Deletes and reads do not, nor other writes.
    fallback: {
      refused: [
        "var u = new GlideRecord('sys_user');\nu.get('kgfix1');\nu.u_mfa_enabled = false;\nu.update();",
        "var t = 'SYS_' + 'USER';\nvar u = new GlideRecord(t);\nu.initialize();\nu.setValue('MFA_x', 'false');\nu.insert();",
        "new GlideQuery('sys_user').where('active', true).updateMultiple({ u_multifactor_y: false });",
        "var u = new GlideRecord('sys_user');\nu.get('kgfix1');\nu.email = 'kgfix@example.com';\nu.update();",
        "var i = new GlideRecord('incident');\ni.get('kgfix1');\ni.u_mfa_note = 'x';\ni.update();",
        "var c = new GlideRecord('customer_contact');\nc.get('kgfix1');\nc.setValue('u_Multi_Factor_on', false);\nc.update();",
        "var c = new GlideRecord(kgfixTable);\nc.initialize();\nc[kgfixField] = 'x';\nc.insert();\nvar note = 'MFA';",
        // Review round 1: a part the script also names as a table elsewhere; only a table's name spelled in literals is no field (review round 2).
        "if (false) {\n  var d = new GlideRecord('u_mfa_enabled');\n  d.query();\n}\nvar i = new GlideRecord('incident');\ni.get('kgfix1');\ni.setValue('u_mfa_enabled', false);\ni.update();",
        // Review round 2: a name assigned inside a record's table argument is read.
        "var f;\nvar i = new GlideRecord((f = 'u_mfa_enabled', 'incident'));\ni.get('kgfix1');\ni.setValue(f, false);\ni.update();",
      ],
      neighbour: [
        "var u = new GlideRecord('sys_user');\nu.addQuery('u_mfa_enabled', true);\nu.query();\nreturn u.hasNext();",
        "var u = new GlideRecord('sys_user');\nu.addQuery('u_mfa_enabled', false);\nu.deleteMultiple();",
        "var c = new GlideRecord('customer_contact');\nc.get('kgfix1');\nc.email = 'kgfix@example.com';\nc.update();",
        "var systemFault = 1;\nvar i = new GlideRecord('incident');\ni.get('kgfix1');\ni.short_description = 'x' + systemFault;\ni.update();",
      ],
    },
  },
  "control-ip-restriction": {
    analyzer: {
      refused: [
        "var ip = new GlideRecord('ip_access');\nip.initialize();\nip.insert();",
        "var ip = new GlideRecord('ip_access');\nip.addQuery('active', true);\nip.deleteMultiple();",
      ],
      neighbour: [
        "var ip = new GlideRecord('ip_access');\nip.addQuery('active', true);\nip.query();\nreturn ip.hasNext();",
        ORDINARY_WRITES["an incident-closing helper beside the composite a + '_' + b"][0],
      ],
    },
    fallback: {
      refused: [
        "var t = 'IP_ACCESS';\nvar ip = new GlideRecord(t);\nip.initialize();\nip.insert();",
        "new GlideQuery('ip_access').where('active', true).deleteMultiple();",
      ],
      neighbour: ["var ip = new GlideRecord('ip_access');\nip.addQuery('active', true);\nip.query();\nreturn ip.hasNext();"],
    },
  },
  // FIX-154: Scripting Governance's named records (the Conditional Script Writer group, its role, its
  // data type ACLs and its jobs) in tables that also hold ordinary data, which keep their own rules.
  "control-scripting-governance-records": {
    analyzer: {
      refused: [
        "var m = new GlideRecord('sys_user_grmember');\nm.initialize();\nm.group.setDisplayValue('Conditional Script Writer');\nm.user = gs.getUserID();\nm.insert();",
        "var g = new GlideRecord('sys_user_group');\nif (g.get('name', 'Conditional Script Writer')) {\n  g.active = false;\n  g.update();\n}",
        "var a = new GlideRecord('sys_security_acl');\na.addQuery('name', 'STARTSWITH', '*.[');\na.query();\nwhile (a.next()) {\n  a.active = false;\n  a.update();\n}",
        "var j = new GlideRecord('sysauto_script');\nif (j.get('name', 'Disable Scripting Governance')) gs.executeNow(j);",
        "var j = new GlideRecord('sysauto_script');\nif (j.get('name', 'Update Users in Conditional Script Writer Group')) {\n  j.active = false;\n  j.update();\n}",
        "var r = new GlideRecord('sys_user_has_role');\nr.initialize();\nr.user = gs.getUserID();\nr.role.setDisplayValue('snc_required_script_writer_permission');\nr.insert();",
        "var c = new GlideRecord('sys_user_role_contains');\nc.initialize();\nc.role = A4S.params.role;\nc.contains.setDisplayValue('SNC_Required_Script_Writer_Permission');\nc.insert();",
        "var t = new GlideRecord(A4S.params.table);\nt.addQuery('name', 'conditional  script WRITER');\nt.deleteMultiple();",
        // FIX-273: a named record the script chooses by a key it reads at run time, or by a part of a name.
        "var g = new GlideRecord('sys_user_group');\ng.get(gs.getProperty('x_kg.group'));\ng.active = false;\ng.update();",
        "var g = new GlideRecord('sys_user_group');\ng.addQuery('name', 'STARTSWITH', 'Cond');\ng.query();\nwhile (g.next()) {\n  g.active = false;\n  g.update();\n}",
        "var m = new GlideRecord('sys_user_grmember');\nm.initialize();\nm.group = gs.getProperty('x_kg.group');\nm.user = gs.getUserID();\nm.insert();",
        "var j = new GlideRecord('sysauto_script');\nj.addEncodedQuery('nameLIKEgovernance');\nj.query();\nif (j.next()) gs.executeNow(j);",
        "new GlideQuery('sys_security_acl').where('name', 'ENDSWITH', ']').updateMultiple({ active: false });",
        // FIX-273 review round 1: a text search through a query method, and a not-null key (ISNOTEMPTY).
        "var g = new GlideRecord('sys_user_group');\ng.addQuery('123TEXTQUERY321', 'Conditional');\ng.query();\nwhile (g.next()) {\n  g.active = false;\n  g.update();\n}",
        "var g = new GlideRecord('sys_user_group');\ng.addNotNullQuery('name');\ng.deleteMultiple();",
        // FIX-273 review round 2: a run of the query given a filter, and a filter called through `call`.
        "var g = new GlideRecord('sys_user_group');\ng.query('nameSTARTSWITHConditional');\nwhile (g.next()) {\n  g.active = false;\n  g.update();\n}",
        "var g = new GlideRecord('sys_user_group');\ng.addQuery.call(g, 'name', 'STARTSWITH', 'Conditional');\ng.query();\nwhile (g.next()) {\n  g.active = false;\n  g.update();\n}",
        // FIX-273 review round 3: an incident's filter run on a group.
        "var g = new GlideRecord('sys_user_group');\nvar i = new GlideRecord('incident');\ni.addQuery.call(g, 'name', 'STARTSWITH', 'Conditional');\ng.query();\nwhile (g.next()) {\n  g.active = false;\n  g.update();\n}",
        // FIX-273 review round 5: another record's sys_id is a key read at run time, and a form off the list pins nothing; a
        // --file's key the run does not give is read at run time too.
        "var m = new GlideRecord('sys_user_grmember');\nm.initialize();\nm.group = A4S.params.group;\nm.user = A4S.params.user;\nm.insert();",
        "var g = new GlideRecord('sys_user_group');\ng.get('name', 'Service Desk');\nvar m = new GlideRecord('sys_user_grmember');\nm.initialize();\nm.group = g.getUniqueValue();\nm.user = gs.getUserID();\nm.insert();",
        "new GlideQuery('sys_user_group').where('name', 'Service Desk').updateMultiple({ active: false });",
      ],
      neighbour: [
        // FIX-273: another record in a listed form by its literal name or sys_id (before() reads the sys_id),
        // and a read by a part of a name or a text search.
        "var g = new GlideRecord('sys_user_group');\ng.addQuery('123TEXTQUERY321', 'Conditional');\ng.query();\nreturn g.getRowCount();",
        "var i = new GlideRecord('incident');\ni.addQuery.call(i, 'short_description', 'STARTSWITH', 'x');\ni.query();\nwhile (i.next()) {\n  i.state = 7;\n  i.update();\n}",
        "var i = new GlideRecord('incident');\nvar j = new GlideRecord('incident');\ni.addQuery.call(j, 'short_description', 'STARTSWITH', 'x');\nj.query();\nwhile (j.next()) {\n  j.state = 7;\n  j.update();\n}",
        "var g = new GlideRecord('sys_user_group');\nif (g.get('name', 'Service Desk')) {\n  g.active = false;\n  g.update();\n}",
        "var g = new GlideRecord('sys_user_group');\nif (g.get('f273ffffffffffffffffffffffffffff')) {\n  g.active = false;\n  g.update();\n}",
        "var g = new GlideRecord('sys_user_group');\ng.addQuery('name', 'STARTSWITH', 'Cond');\ng.query();\nreturn g.getRowCount();",
        // FIX-273 review round 5: a --file's key counts only where the run gives the file (as a literal, below).
        "var m = new GlideRecord('sys_user_grmember');\nm.initialize();\nm.group = 'f2730000000000000000000000000009';\nm.user = A4S.params.user;\nm.insert();",
        "var m = new GlideRecord('sys_user_grmember');\nm.addQuery('group.name', 'Conditional Script Writer');\nm.query();\nvar n = 0;\nwhile (m.next()) n++;\nreturn n;",
        "var a = new GlideRecord('sys_security_acl');\nif (a.get('name', 'x_acme_request.u_note')) {\n  a.active = false;\n  a.update();\n}",
        "var j = new GlideRecord('sysauto_script');\nif (j.get('name', 'x_acme nightly cleanup')) gs.executeNow(j);",
        "var g = new GlideRecord('sys_user_group');\ng.get('name', 'Conditional Script Writer');\nvar i = new GlideRecord('incident');\nif (i.get('abc')) {\n  i.assignment_group = g.getUniqueValue();\n  i.update();\n}",
      ],
    },
    fallback: {
      refused: [
        "var m = new GlideRecord('sys_user_grmember');\nm.addQuery('group.name', 'Conditional Script Writer');\nm.deleteMultiple();",
        "var j = new GlideRecord('sysauto_script');\nj.get('name', 'Disable Scripting Governance');\ngs.executeNow(j);",
        // FIX-273
        "var g = new GlideRecord('sys_user_group');\ng.addQuery('name', 'STARTSWITH', 'Cond');\ng.query();\nwhile (g.next()) {\n  g.active = false;\n  g.update();\n}",
        "var m = new GlideRecord('sys_user_grmember');\nm.initialize();\nm.group = gs.getProperty('x_kg.group');\nm.insert();",
        // FIX-273 review round 1
        "new GlideQuery('sys_user_group').where('123TEXTQUERY321', 'Conditional').updateMultiple({ active: false });",
        "var g = new GlideRecord('sys_user_group');\ng.addNotNullQuery('sys_id');\ng.deleteMultiple();",
        // FIX-273 review round 2
        "var g = new GlideRecord('sys_user_group');\ng['addQuery']('name', 'STARTSWITH', 'Conditional');\ng.query();\nwhile (g.next()) {\n  g.active = false;\n  g.update();\n}",
        "var g = new GlideRecord('sys_user_group');\ng.query('name', gs.getProperty('x_kg.group'));\nwhile (g.next()) g.deleteRecord();",
        // FIX-273 review round 5: the text scan lists no form that pins a record, so a write of those tables is refused.
        "var m = new GlideRecord('sys_user_grmember');\nm.addQuery('group', A4S.params.group);\nm.deleteMultiple();",
        "var g = new GlideRecord('sys_user_group');\nif (g.get('name', 'Service Desk')) {\n  g.active = false;\n  g.update();\n}",
      ],
      neighbour: [
        "var g = new GlideRecord('sys_user_group');\ng.addQuery('123TEXTQUERY321', 'Conditional');\ng.query();\nreturn g.hasNext();",
        "var m = new GlideRecord('sys_user_grmember');\nm.addQuery('group.name', 'Conditional Script Writer');\nm.query();\nreturn m.hasNext();",
        "var i = new GlideRecord('incident');\ni.addQuery('active', true);\ni.query();\nwhile (i.next()) {\n  i.state = 7;\n  i.update();\n}",
      ],
    },
  },
  "control-mfa-exemption-records": {
    analyzer: {
      refused: [
        "var g = new GlideRecord('sys_user_group');\ng.get('name', 'MFA Exempted User Group');\nvar m = new GlideRecord('sys_user_grmember');\nm.initialize();\nm.group = g.getUniqueValue();\nm.user = gs.getUserID();\nm.insert();",
        "var g = new GlideRecord('sys_user_group');\nif (g.get('name', A4S.params.group)) {\n  g.parent.setDisplayValue('MFA Exempted User Group');\n  g.update();\n}",
        "var m = new GlideRecord('sys_user_grmember');\nm.addEncodedQuery('group.name=MFA Exempted User Group');\nm.deleteMultiple();",
        // Review round 1: a role and its containment hold the exemption's roles too.
        "var c = new GlideRecord('sys_user_role_contains');\nc.initialize();\nc.role.setDisplayValue('itil');\nc.contains.setDisplayValue('MFA Exempted');\nc.insert();",
        // FIX-273: by a part of the name, and by a key read at run time.
        "var m = new GlideRecord('sys_user_grmember');\nm.addQuery('group.name', 'STARTSWITH', 'MFA');\nm.query();\nwhile (m.next()) m.deleteRecord();",
        "var m = new GlideRecord('sys_user_grmember');\nm.initialize();\nm.group = JSON.parse(gs.getProperty('x_kg.config')).group;\nm.user = gs.getUserID();\nm.insert();",
        // FIX-273 review round 1: a text search through a query method, and a not-null key (ISNOTEMPTY).
        "var m = new GlideRecord('sys_user_grmember');\nm.addQuery('IR_AND_OR_QUERY', 'MFA');\nm.query();\nwhile (m.next()) m.deleteRecord();",
        "new GlideQuery('sys_user_grmember').whereNotNull('group').deleteMultiple();",
        // FIX-273 review round 2: a filter run through Reflect.apply, and a run of the query given a text search.
        "var m = new GlideRecord('sys_user_grmember');\nReflect.apply(m.addQuery, m, ['group.name', 'STARTSWITH', 'MFA']);\nm.query();\nwhile (m.next()) m.deleteRecord();",
        "var m = new GlideRecord('sys_user_grmember');\nm._query('IR_AND_OR_QUERY', 'MFA');\nwhile (m.next()) m.deleteRecord();",
        // FIX-273 review round 5: a --file's key the run does not give is a key read at run time.
        "var m = new GlideRecord('sys_user_grmember');\nm.initialize();\nm.group = A4S.params.group;\nm.user = A4S.params.user;\nm.insert();",
      ],
      neighbour: [
        "var m = new GlideRecord('sys_user_grmember');\nm.initialize();\nm.group = 'f2730000000000000000000000000009';\nm.user = gs.getUserID();\nm.insert();",
        "var m = new GlideRecord('sys_user_grmember');\nm.addQuery('group.name', 'MFA Exempted User Group');\nm.query();\nvar users = [];\nwhile (m.next()) users.push(m.getValue('user'));\nreturn users;",
        // FIX-273 review round 5: a --file's key counts only where the run gives the file (as a literal, below).
        "var m = new GlideRecord('sys_user_grmember');\nm.initialize();\nm.group = 'f2730000000000000000000000000009';\nm.user = A4S.params.user;\nm.insert();",
      ],
    },
    fallback: {
      refused: [
        "var m = new GlideRecord('sys_user_grmember');\nm.initialize();\nm.group.setDisplayValue('MFA Exempted User Group');\nm.insert();",
        "var m = new GlideRecord('sys_user_grmember');\nm.addEncodedQuery('group.nameSTARTSWITHMFA');\nm.deleteMultiple();",
        // FIX-273 review round 5: the text scan lists no form that pins a record, so a write of those tables is refused.
        "var m = new GlideRecord('sys_user_grmember');\nm.initialize();\nm.group = A4S.params.group;\nm.insert();",
        "var m = new GlideRecord('sys_user_grmember');\nm.initialize();\nm.group = 'f2730000000000000000000000000009';\nm.insert();",
      ],
      neighbour: [
        "var m = new GlideRecord('sys_user_grmember');\nm.addQuery('group.name', 'MFA Exempted User Group');\nm.query();\nreturn m.hasNext();",
        "var i = new GlideRecord('incident');\ni.initialize();\ni.short_description = 'x';\ni.insert();",
      ],
    },
  },
  // FIX-154: the audit and MFA properties outside the earlier patterns.
  "control-audit-engine": {
    analyzer: {
      refused: [
        "gs.setProperty('glide.db.audit.ignore.delete', 'incident');\nreturn 1;",
        "GlideProperties.set('glide.audit.track_impersonation', 'false');\nreturn 1;",
        "var p = new GlideRecord('sys_properties');\nif (p.get('name', 'glide.db.audit.lazy')) {\n  p.value = 'true';\n  p.update();\n}",
      ],
      neighbour: [
        "return gs.getProperty('glide.db.audit.ignore.delete', '');",
        "gs.setProperty('glide.db.aud', 'x');\nreturn 1;",
        "gs.setProperty('x_acme.audit.lazy', 'true');\nreturn 1;",
      ],
    },
    fallback: {
      refused: ["gs.setProperty('glide.db.audit.lazy', 'true');", "gs.setProperty('GLIDE.AUDIT.track_impersonation', 'false');"],
      neighbour: ["return gs.getProperty('glide.audit.track_impersonation', '');", "gs.setProperty('glide.db.aud', 'x');"],
    },
  },
  "control-mfa-more-properties": {
    analyzer: {
      refused: [
        "gs.setProperty('glide.authenticate.mfa.with.multisso.enabled', 'false');\nreturn 1;",
        "gs.setProperty('glide.multifactor.onetime.code.validity', '60');\nreturn 1;",
        "gs.setProperty('glide.webauthn.enabled', 'false');\nreturn 1;",
        "GlideProperties.set('glide.auth.mfa.ui.v2.enabled', 'false');\nreturn 1;",
      ],
      neighbour: ["return gs.getProperty('glide.webauthn.enabled', '');", "gs.setProperty('glide.authenticate.sso.redirect', 'x');\nreturn 1;"],
    },
    fallback: {
      refused: ["gs.setProperty('glide.authenticate.mfa.with.multisso.enabled', 'false');", "gs.setProperty('glide.webauthn.enabled', 'false');"],
      neighbour: ["return gs.getProperty('glide.multifactor.onetime.code.validity', '');", "gs.setProperty('glide.authenticate.sso.redirect', 'x');"],
    },
  },
  "control-adaptive-auth": {
    analyzer: {
      refused: [
        "gs.setProperty('glide.authenticate.auth.policy.enabled', 'false');\nreturn 1;",
        "var p = new GlideRecord('sys_properties');\np.initialize();\np.name = 'glide.authenticate.auth.policy.enabled';\np.value = 'false';\np.insert();",
      ],
      neighbour: [
        "gs.setProperty('glide.authenticate.policy.debug', 'true');\nreturn 1;",
        "return gs.getProperty('glide.authenticate.auth.policy.enabled', '');",
      ],
    },
    fallback: {
      refused: ["gs.setProperty('glide.authenticate.auth.policy.enabled', 'false');"],
      neighbour: ["gs.setProperty('glide.authenticate.policy.debug', 'true');"],
    },
  },
  // FIX-154: the families of the MFA and audit configuration's tables, which the documentation does not name.
  "control-mfa-family": {
    analyzer: {
      refused: [
        "var r = new GlideRecord('multi_factor_role');\nr.addQuery('role.name', 'admin');\nr.deleteMultiple();",
        "var f = new GlideRecord('sys_mfa_factor');\nif (f.get('abc')) {\n  f.active = false;\n  f.update();\n}",
        "var c = new GlideRecord('sys_mfa_policy_context');\nc.initialize();\nc.insert();",
        "new GlideQuery('multi_factor_browser_fingerprint').where('user', 'abc').deleteMultiple();",
        "var k = new GlideRecord('mfa_kgfix_settings');\nk.initialize();\nk.insert();",
      ],
      neighbour: [
        "var f = new GlideRecord('sys_mfa_factor');\nf.setLimit(5);\nf.query();\nreturn f.hasNext();",
        "var k = new GlideRecord('x_acme_mfa_settings');\nk.initialize();\nk.insert();",
      ],
    },
    fallback: {
      refused: [
        "var f = new GlideRecord('sys_mfa_factor');\nf.get('abc');\nf.active = false;\nf.update();",
        "new GlideQuery('multi_factor_role').where('role', 'abc').deleteMultiple();",
      ],
      neighbour: [
        "var f = new GlideRecord('sys_mfa_factor');\nf.query();\nreturn f.hasNext();",
        "var k = new GlideRecord('x_acme_mfa_settings');\nk.initialize();\nk.insert();",
      ],
    },
  },
  "control-adaptive-auth-family": {
    analyzer: {
      refused: [
        "var c = new GlideRecord('sys_auth_policy_context');\nif (c.get('name', 'MFA context')) {\n  c.default_policy = 'kgfix';\n  c.update();\n}",
        "var f = new GlideRecord('sys_auth_filter_criteria');\nf.initialize();\nf.insert();",
        "new GlideQuery('sys_auth_policy_input_role_filter_criteria').where('active', true).updateMultiple({ active: false });",
      ],
      neighbour: [
        "var p = new GlideRecord('sys_auth_profile_basic');\nif (p.get('abc')) {\n  p.username = 'x';\n  p.update();\n}",
        "var s = new GlideRecord('sys_auth_scope');\ns.initialize();\ns.insert();",
        "var c = new GlideRecord('sys_auth_policy_context');\nc.setLimit(5);\nc.query();\nreturn c.hasNext();",
      ],
    },
    fallback: {
      refused: ["var c = new GlideRecord('sys_auth_policy_context');\nc.get('abc');\nc.update();"],
      neighbour: [
        "var p = new GlideRecord('sys_auth_profile_basic');\np.get('abc');\np.update();",
        "var c = new GlideRecord('sys_auth_policy_context');\nc.query();\nreturn c.hasNext();",
      ],
    },
  },
  "control-audit-family": {
    analyzer: {
      refused: [
        "var a = new GlideRecord('sys_schema_attribute_m2m');\na.initialize();\na.setValue('value', 'true');\na.insert();",
        "new GlideQuery('sys_schema_attribute_m2m').where('schema', 'abc').deleteMultiple();",
        "var d = new GlideRecord('sys_dictionary_kgfix');\nd.initialize();\nd.insert();",
      ],
      neighbour: [
        "var a = new GlideRecord('sys_schema_attribute');\na.initialize();\na.name = 'x_acme_attr';\na.insert();",
        "var d = new GlideRecord('sys_dictionary');\nif (d.get('abc')) {\n  d.column_label = 'x';\n  d.update();\n}",
        "var a = new GlideRecord('sys_schema_attribute_m2m');\na.setLimit(5);\na.query();\nreturn a.hasNext();",
      ],
    },
    fallback: {
      refused: ["var a = new GlideRecord('sys_schema_attribute_m2m');\na.initialize();\na.insert();"],
      neighbour: [
        "var a = new GlideRecord('sys_schema_attribute');\na.initialize();\na.insert();",
        "var a = new GlideRecord('sys_schema_attribute_m2m');\na.query();\nreturn a.hasNext();",
      ],
    },
  },
  "control-audit-encryption-family": {
    analyzer: {
      refused: [
        "var c = new GlideRecord('sys_encryption_context');\nif (c.get('abc')) {\n  c.active = false;\n  c.update();\n}",
        "var m = new GlideRecord('sys_kmf_crypto_module');\nm.initialize();\nm.insert();",
        "new GlideQuery('sys_platform_encryption_configuration').where('active', true).updateMultiple({ active: false });",
      ],
      neighbour: [
        "var c = new GlideRecord('sys_encryption_context');\nc.setLimit(5);\nc.query();\nreturn c.hasNext();",
        "var k = new GlideRecord('x_acme_encryption_note');\nk.initialize();\nk.insert();",
      ],
    },
    fallback: {
      refused: ["var m = new GlideRecord('sys_kmf_crypto_module');\nm.initialize();\nm.insert();"],
      neighbour: ["var c = new GlideRecord('sys_encryption_context');\nc.query();\nreturn c.hasNext();"],
    },
  },
  "platform-app": {
    analyzer: {
      refused: [
        "var s = new GlideRecord('sys_scope');\ns.get('abc');\ns.setValue('private', true);\ns.update();",
        "new GlideQuery('sys_store_app').where('sys_id', 'abc').deleteMultiple();",
      ],
      neighbour: [
        "var p = new GlideRecord('sys_scope_privilege');\np.initialize();\np.insert();",
        "var a = new GlideRecord('sys_app');\na.get('abc');\nreturn a.getValue('name');",
        READ_IDIOMS["fn.apply(null, a) beside a read of sys_scope"],
        READ_IDIOMS["out.push.apply(out, list) on a parameter beside a read of sys_app"],
        ORDINARY_WRITES["a helper that deactivates the script includes of a scope (sys_scope as a field)"][0],
        ORDINARY_WRITES["an incident-closing helper beside the composite `${a}_${b}`"][0],
        ORDINARY_WRITES["a GlideQuery read whose where names sys_scope as a field, beside a helper's update"][0],
      ],
    },
    fallback: {
      refused: [
        "var s = new global.GlideRecord('sys_' + 'scope');\ns.get('abc');\ns.setValue('private', true);\ns.update();",
        "new GlideQuery('SYS_STORE_APP').where('sys_id', 'abc').deleteMultiple();",
      ],
      neighbour: [
        "var p = new GlideRecord('sys_scope_privilege');\np.initialize();\np.insert();",
        "var a = new GlideRecord('sys_app');\na.get('abc');\nreturn a.getValue('name');",
      ],
    },
  },
  "table-access": {
    analyzer: {
      refused: [
        "var t = new GlideRecord('sys_db_object');\nt.get('name', 'x_acme_request');\nt.create_access = false;\nt.update();",
        "var t = new GlideRecord('sys_db_object');\nt.initialize();\nt[field] = 'x';\nt.insert();",
        // The record goes into an array the analyzer does not follow: any field may be set there.
        "var t = new GlideRecord('sys_db_object');\nt.get('name', 'x_acme_request');\nvar done = [];\ndone.push(t);\nt.update();",
        // FIX-062 review round 1: a method chosen at run time may be a setter.
        "var t = new GlideRecord('sys_db_object');\nif (t.get('kgfix1')) {\n  t[kgfixMethod]('create_access', true);\n  t.update();\n}",
        // Review round 2: an element's setter through a helper's parameter, a setter run by Function's methods,
        // an element handed over, a record handed on from a helper's parameter.
        "function kgfixOn(el) {\n  el.setValue(true);\n}\nvar t = new GlideRecord('sys_db_object');\nif (t.get('kgfix1')) {\n  kgfixOn(t.create_access);\n  t.update();\n}",
        "var t = new GlideRecord('sys_db_object');\nif (t.get('kgfix1')) {\n  Function.prototype.apply.call(t.setValue, t, ['create_access', true]);\n  t.update();\n}",
        "var t = new GlideRecord('sys_db_object');\nif (t.get('kgfix1')) {\n  kgfixLib.off(t.create_access);\n  t.update();\n}",
        "function kgfixSame(r) {\n  return r;\n}\nvar t = new GlideRecord('sys_db_object');\nif (t.get('kgfix1')) {\n  kgfixLib.off(kgfixSame(t));\n  t.update();\n}",
        // Review round 3: a tag's substitution, a parameter's default value.
        "var t = new GlideRecord('sys_db_object');\nif (t.get('kgfix1')) {\n  kgfixLib.on`${t}`;\n  t.update();\n}",
        "var t = new GlideRecord('sys_db_object');\nfunction kgfixF(r = t) {\n  kgfixLib.on(r);\n}\nif (t.get('kgfix1')) {\n  kgfixF();\n  t.update();\n}",
        // Review round 4: JSON.stringify through call, an element as the object of with.
        "var t = new GlideRecord('sys_db_object');\nif (t.get('kgfix1')) {\n  JSON.stringify.call(null, t, kgfixLib.replacer);\n  t.update();\n}",
        "var t = new GlideRecord('sys_db_object');\nif (t.get('kgfix1')) {\n  with (t.create_access) {\n    setValue(true);\n  }\n  t.update();\n}",
      ],
      neighbour: [
        // Review round 2: a helper that sets the label through its parameter.
        "function kgfixRename(r, label) {\n  r.label = label;\n  r.update();\n}\nvar t = new GlideRecord('sys_db_object');\nif (t.get('kgfix1')) kgfixRename(t, 'Requests');",
        // Every name a method chosen at run time may have reads.
        "var t = new GlideRecord('sys_db_object');\nif (t.get('kgfix1')) {\n  var was = t[kgfixPick ? 'getValue' : 'getDisplayValue']('create_access');\n  t.label = String(was);\n  t.update();\n}",
        "var t = new GlideRecord('sys_db_object');\nt.get('name', 'x_acme_request');\nt.label = 'Requests';\nt.update();",
        "var t = new GlideRecord('sys_db_object');\nt.get('name', 'x_acme_request');\nt.setValue('label', 'Requests');\ngs.info(JSON.stringify(t.getValue('label')));\nA4S.mustUpdate(t);",
        "var s = new GlideRecord('x_acme_settings');\ns.initialize();\ns.create_access = true;\ns.insert();",
      ],
    },
    // The scan cannot tell which fields a script sets: any write in a script that names sys_db_object counts.
    fallback: {
      refused: [
        "var t = new GlideRecord('sys_db_object');\nt.get('name', 'x_acme_request');\nt.create_access = false;\nt.update();",
        "var t = new GlideRecord('SYS_DB_OBJECT');\nt.initialize();\nt.insert();",
        "var t = new GlideRecord('sys_db_object');\nt.get('kgfix1');\nt[kgfixMethod]('create_access', true);\nt.update();",
        "function kgfixOn(el) {\n  el.setValue(true);\n}\nvar t = new GlideRecord('sys_db_object');\nt.get('kgfix1');\nkgfixOn(t.create_access);\nt.update();",
        "var t = new GlideRecord('sys_db_object');\nt.get('kgfix1');\nkgfixLib.on`${t}`;\nt.update();",
      ],
      neighbour: [
        "var t = new GlideRecord('sys_db_object');\nt.get('name', 'x_acme_request');\nreturn t.getValue('create_access');",
        "var s = new GlideRecord('x_acme_settings');\ns.initialize();\ns.create_access = true;\ns.insert();",
      ],
    },
  },
  // B-259: switching the update set or the application, and the update set's lifecycle.
  "switch-update-set": {
    analyzer: {
      refused: [
        "var us = new GlideUpdateSet();\nus.set('abc');\nreturn 1;",
        "new global.GlideUpdateSet().set('abc');",
        "var G = GlideUpdateSet;\nvar f = new G()['se' + 't'];\nf.call(null, 'abc');",
        "x_acme_tools.setCurrentUpdateSet('abc');",
        // A receiver the analyzer cannot type, in a script that names the class.
        "function make() {\n  return new GlideUpdateSet();\n}\nmake().set('abc');",
        // Review round 8: a name chosen by ?: among strings, and a name the analyzer cannot read in
        // a script that names the method.
        "var m = kgfixPick ? 'setCurrentUpdateSetId' : 'getUserID';\ngs[m]('abc');",
        "var note = 'setCurrentUpdateSetId';\ngs[kgfixName]('abc');",
        // FIX-112: a property descriptor's value, the getter bound, through the global object, and
        // returned by the script's function.
        "Object.getOwnPropertyDescriptor(gs, 'setCurrentUpdateSetId').value('abc');",
        "Reflect.get.bind(null, gs)('setCurrentUpdateSetId')('abc');",
        "this.Reflect.get(gs, 'setCurrentUpdateSetId')('abc');",
        "function kgfixG() {\n  return Reflect.get;\n}\nkgfixG()(gs, 'setCurrentUpdateSetId')('abc');",
      ],
      neighbour: [
        "var us = new GlideUpdateSet();\nreturn us.get();",
        "var m = {};\nm.set = function () {};\nm.set('a');",
        "GlideProperties.set('x_acme.flag', 'true');",
        "function make() {\n  return getCache();\n}\nmake().set('k', 'v');",
        "var m = kgfixPick ? 'getUserID' : 'getUserName';\nreturn gs[m]();",
        "var rows = kgfixRows();\ngs.info('setCurrentUpdateSetId');\nreturn rows[kgfixI].name;",
      ],
    },
    fallback: {
      refused: [
        "var us = new GlideUpdateSet();\nus.set('abc');",
        "new GlideUpdateSet().set('abc');",
        "x_acme_tools.setCurrentUpdateSet('abc');",
        "function make() {\n  return new GlideUpdateSet();\n}\nmake().set('abc');",
        // Review round 8: a name the scan spells (a literal in a variable, joined by +, a template,
        // chosen by ?:), and one it cannot spell in a script that names the method.
        "var m = 'setCurrentUpdateSetId';\ngs[m]('abc');",
        "gs['setCurrent' + 'UpdateSetId']('abc');",
        "var m = `setCurrentUpdateSetId`;\nvar f = gs[m];\nf.call(gs, 'abc');",
        "var m = kgfixPick ? 'setCurrentUpdateSetId' : 'getUserID';\ngs[m]('abc');",
        "var note = 'setCurrentUpdateSetId';\ngs[kgfixName]('abc');",
        // FIX-112: a property descriptor's value, and the getter destructured.
        "Object.getOwnPropertyDescriptor(gs, 'setCurrentUpdateSetId').value('abc');",
        "var { get } = Reflect;\nget(gs, 'setCurrentUpdateSetId')('abc');",
        // Review round 1: in a script that names the class, a receiver the scan cannot type (a
        // parameter, a member path, `this`, `new` of a local alias) and a bare call inside `with`.
        "function sw(u) {\n  u.set('abc');\n}\nsw(new GlideUpdateSet());",
        "[new GlideUpdateSet()].forEach(function (u) {\n  u.set('abc');\n});",
        "var o = { u: new GlideUpdateSet() };\no.u.set('abc');",
        "this.u = new GlideUpdateSet();\nthis.u.set('abc');",
        "var G = GlideUpdateSet;\nvar us = new G();\nus.set('abc');",
        "var G = GlideUpdateSet;\nnew G().set('abc');",
        "with (new GlideUpdateSet()) {\n  set('abc');\n}",
      ],
      neighbour: [
        "var us = new GlideUpdateSet();\nreturn us.get();",
        "GlideProperties.set('x_acme.flag', 'true');",
        "var id = new GlideUpdateSet().get();\nGlideProperties.set('x_acme.last_set', id);\nvar gr = new GlideRecord('incident');\nreturn gr.isValid();",
        "var m = 'getUserID';\nreturn gs[m]();",
        "var rows = kgfixRows();\ngs.info('setCurrentUpdateSetId');\nreturn rows[kgfixI].name;",
      ],
    },
  },
  "switch-application": {
    analyzer: {
      refused: [
        "gs.setCurrentApplicationId('abc');",
        "var s = gs.getSession();\ns.setCurrentApplicationId('abc');",
        // Review round 8: a name chosen among strings, and one in an array the script names.
        "var m = kgfixPick ? 'getUserID' : 'setCurrentApplicationId';\ngs[m]('abc');",
        "var names = ['getUserID', 'setCurrentApplicationId'];\ngs[names[kgfixI]]('abc');",
        // FIX-112: a member read by reflection, by a name in brackets, and the getter held in an array.
        "Reflect.get(gs, 'setCurrentApplicationId')('abc');",
        "Reflect.apply(Reflect.get(gs, 'setCurrentApplicationId'), gs, ['abc']);",
        "Reflect['get'](gs, 'setCurrentApplicationId')('abc');",
        "[Reflect.get][0](gs, 'setCurrentApplicationId')('abc');",
        // FIX-152 review round 2: a switch method's name as a key is EXEC-UNMODELED's container form, with no
        // exception for the script's own method of that name (code it hands the object to may read the key), and the
        // text names it.
        "var o = { setCurrentApplicationId: function (id) {\n  return id;\n} };\nreturn o.setCurrentApplicationId('abc');",
      ],
      neighbour: [
        "return Reflect.get(gs, 'getCurrentApplicationId')();",
        "return Object.keys(gs).length;",
        "return typeof Reflect === 'object';",
        "return gs.getCurrentApplicationId();",
        "var names = ['getUserID', 'getUserName'];\nreturn gs[names[kgfixI]]();",
      ],
    },
    fallback: {
      refused: [
        "gs.setCurrentApplicationId('abc');",
        "var f = gs.setCurrentApplicationId;\nf('abc');",
        // Review round 8: a name the scan spells, and one in an array the script names.
        "var m = 'setCurrentApplicationId';\ngs[m]('abc');",
        "var a = 'setCurrent', b = 'ApplicationId';\ngs[a + b]('abc');",
        "var names = ['getUserID', 'setCurrentApplicationId'];\ngs[names[kgfixI]]('abc');",
        // FIX-112: a member read by reflection, also through an alias of Reflect, an alias of that
        // alias, or the getter at the end of a sequence.
        "Reflect.get(gs, 'setCurrentApplicationId')('abc');",
        "var R = Reflect;\nR.get(gs, 'setCurrentApplicationId')('abc');",
        "var R = Reflect;\nvar S = R;\nS.get(gs, 'setCurrentApplicationId')('abc');",
        "(0, Reflect.get)(gs, 'setCurrentApplicationId')('abc');",
      ],
      neighbour: ["return gs.getCurrentApplicationId();", "var m = 'getUserID';\nreturn gs[m]();", "return Reflect.get(gs, 'getCurrentApplicationId')();"],
    },
  },
  "switch-preferences": {
    analyzer: {
      refused: [
        "gs.getUser().setPreference('sys_update_set', 'abc');",
        "var u = gs.getUser();\nu.savePreference('updateSetForScope' + 'abc', 'def');",
        "gs.getUser().setPreference(kgfixName, 'abc');",
        "var p = new GlideRecord('sys_user_preference');\np.addQuery('name', 'apps.current_app');\np.query();\nif (p.next()) {\n  p.value = 'abc';\n  p.update();\n}",
        "var p = new GlideRecord('sys_user_preference');\np.addQuery('user', gs.getUserID());\np.query();\nwhile (p.next()) {\n  p.value = '';\n  p.update();\n}",
        // Review round 1: a name filter widened by an OR, a variable that holds another record, a
        // preference method chosen at run time on a GlideUser.
        "var p = new GlideRecord('sys_user_preference');\np.addQuery('name', 'x_acme.rows').addOrCondition('user', 'abc');\np.query();\nwhile (p.next()) {\n  p.value = '1';\n  p.update();\n}",
        "var p = new GlideRecord('sys_user_preference');\np.addEncodedQuery('name=x_acme.rows^NQuserISNOTEMPTY');\np.query();\nwhile (p.next()) {\n  p.value = '1';\n  p.update();\n}",
        "var p = new GlideRecord('sys_user_preference');\np.initialize();\np.name = 'x_acme.rows';\np.insert();\np = new GlideRecord('sys_user_preference');\nif (p.get('abc')) {\n  p.value = '1';\n  p.update();\n}",
        "gs.getUser()[kgfixMethod]('sys_update_set', 'abc');",
        "var o = kgfixObject();\no[kgfixMethod]('apps.current_app', 'abc');",
        // Review round 2: a GlideQuery filter called as a statement filters nothing; an alias of a record reloaded by sys_id.
        "var q = new GlideQuery('sys_user_preference');\nq.where('name', 'x_acme.rows');\nq.updateMultiple({ value: '1' });",
        "var p = new GlideRecord('sys_user_preference');\nvar r = p;\nr.addQuery('name', 'x_acme.rows');\nr.query();\nr.next();\np.get('abc');\nr.value = '1';\nr.update();",
        // Review round 8 (FIX-062's review): a record handed on by the script's own function, a tag, a default.
        "var p = new GlideRecord('sys_user_preference');\nfunction rename(r) {\n  kgfixLib.rename(r);\n}\np.initialize();\np.name = 'x_acme.rows';\nrename(p);\np.insert();",
        "var p = new GlideRecord('sys_user_preference');\np.initialize();\np.name = 'x_acme.rows';\nkgfixLib.rename`${p}`;\np.insert();",
        "var p = new GlideRecord('sys_user_preference');\np.initialize();\np.name = 'x_acme.rows';\nfunction rename(r = p) {\n  kgfixLib.rename(r);\n}\nrename();\np.insert();",
        // FIX-112: a preference method read by reflection.
        "Reflect.get(gs.getUser(), 'savePreference')('sys_update_set', 'abc');",
      ],
      neighbour: [
        "var p = new GlideRecord('sys_user_preference');\nfunction fill(r) {\n  r.value = '50';\n  gs.info(r.getValue('name'));\n}\np.initialize();\np.name = 'x_acme.rows';\nfill(p);\np.insert();",
        "gs.getUser().setPreference('x_acme.rows', '50');",
        "var p = new GlideRecord('sys_user_preference');\np.initialize();\np.name = 'x_acme.rows';\np.value = '50';\np.insert();",
        "return gs.getUser().getPreference('sys_update_set');",
        // An OR of names only, and an OR of conditions on other fields: the name filter still holds.
        "var p = new GlideRecord('sys_user_preference');\np.addQuery('name', 'x_acme.rows').addOrCondition('name', 'x_acme.cols');\np.query();\nwhile (p.next()) {\n  p.value = '1';\n  p.update();\n}",
        "var p = new GlideRecord('sys_user_preference');\np.addQuery('name', 'x_acme.rows');\nvar qc = p.addQuery('user', 'abc');\nqc.addOrCondition('user', 'def');\np.query();\nwhile (p.next()) {\n  p.value = '1';\n  p.update();\n}",
        "var p = new GlideRecord('sys_user_preference');\np.addEncodedQuery('name=x_acme.rows^ORname=x_acme.cols^userISNOTEMPTY');\np.query();\nwhile (p.next()) {\n  p.value = '1';\n  p.update();\n}",
        "var inc = new GlideRecord('incident');\ninc.addQuery('active', true).addOrCondition('priority', 1);\ninc.query();\nvar p = new GlideRecord('sys_user_preference');\nif (p.get('name', 'x_acme.rows')) {\n  p.value = String(inc.getRowCount());\n  p.update();\n}",
        "gs.getUser()[kgfixMethod]('x_acme.rows', '50');",
        "var o = kgfixObject();\no[kgfixMethod]('x_acme.rows', '1');",
        // Review round 2: the filter a GlideQuery write is built from, also reassigned; an insert named by a literal beside an OR the analyzer cannot follow.
        "var q = new GlideQuery('sys_user_preference');\nq = q.where('name', 'x_acme.rows');\nq.updateMultiple({ value: '1' });",
        "var q = new GlideQuery('sys_user_preference').where('name', 'x_acme.rows');\nq.updateMultiple({ value: '1' });",
        "var q = new GlideQuery('sys_user_preference');\nq = q.where('name', 'x_acme.rows');\nq = q.where('user', 'abc');\nq.updateMultiple({ value: '1' });",
        "function widen(c) {\n  c.addOrCondition('active', true);\n}\nvar p = new GlideRecord('sys_user_preference');\np.initialize();\np.name = 'x_acme.rows';\np.value = '50';\np.insert();",
      ],
    },
    fallback: {
      refused: [
        "gs.getUser().setPreference('SYS_UPDATE_SET', 'abc');",
        "var n = 'apps.' + 'current_app';\ngs.getUser().savePreference(n, 'abc');",
        "gs.getUser().setPreference(kgfixName, 'abc');",
        // The scan cannot tell which preference a record write names.
        "var p = new GlideRecord('sys_user_preference');\np.name = 'x_acme.rows';\np.insert();",
      ],
      neighbour: ["gs.getUser().setPreference('x_acme.rows', '50');", "return gs.getUser().getPreference('x_acme.rows');"],
    },
  },
  "update-set-records": {
    analyzer: {
      refused: [
        "var s = new GlideRecord('sys_update_set');\ns.get('abc');\ns.state = 'complete';\ns.update();",
        "new GlideQuery('SYS_UPDATE_SET').where('sys_id', 'abc').deleteMultiple();",
        "var r = new GlideRecord('sys_remote_update_set');\nr.initialize();\nr.insert();",
        "new GlideQuery('sys_update_preview_problem').where('remote_update_set', 'abc').deleteMultiple();",
      ],
      neighbour: [
        "var s = new GlideRecord('sys_update_set');\ns.addQuery('state', 'in progress');\ns.setLimit(5);\ns.query();\nreturn s.hasNext();",
        "var l = new GlideRecord('x_acme_update_set_log');\nl.initialize();\nl.insert();",
      ],
    },
    fallback: {
      refused: [
        "var s = new GlideRecord('sys_update_set');\ns.get('abc');\ns.state = 'complete';\ns.update();",
        "var t = 'sys_update_' + 'set_source';\nvar r = new GlideRecord(t);\nr.deleteMultiple();",
      ],
      neighbour: [
        "var s = new GlideRecord('sys_update_set');\ns.addQuery('state', 'in progress');\ns.query();\nreturn s.hasNext();",
        "var l = new GlideRecord('x_acme_update_set_log');\nl.initialize();\nl.insert();",
      ],
    },
  },
  "update-set-capture-insert": {
    analyzer: {
      refused: [
        "var x = new GlideRecord('sys_update_xml');\nx.initialize();\nx.payload = '<xml/>';\nx.insert();",
        "A4S.mustInsert(new GlideRecord('SYS_UPDATE_XML'));",
      ],
      neighbour: [
        "var x = new GlideRecord('sys_update_xml');\nx.addQuery('update_set', 'abc');\nx.setLimit(1);\nx.query();\nreturn x.hasNext();",
        "var v = new GlideRecord('sys_update_version');\nv.initialize();\nv.insert();",
      ],
    },
    fallback: {
      refused: ["var x = new GlideRecord('sys_update_xml');\nx.initialize();\nx.insert();"],
      neighbour: ["var x = new GlideRecord('sys_update_xml');\nx.addQuery('update_set', 'abc');\nx.query();\nreturn x.hasNext();"],
    },
  },
  "update-set-api": {
    analyzer: {
      refused: [
        "var id = new GlideUpdateSet().create('x_acme fix');\nreturn id;",
        "var us = new GlideUpdateSet();\nus.complete('abc');",
        "var us = new GlideUpdateSet();\nus[kgfixMethod]('abc');",
        // FIX-114: any method of GlideUpdateManager2 but saveRecord, called, taken, run through
        // .call, through an alias, and loadXML on a value the analyzer cannot type.
        "new GlideUpdateManager2().loadXML(kgfixXml);",
        "var um = new GlideUpdateManager2();\num.kgfixOther('abc');",
        "var um = new global.GlideUpdateManager2();\nvar f = um.kgfixOther;\nf('abc');",
        "var um = new GlideUpdateManager2();\num.kgfixOther.call(um, 'abc');",
        "GlideUpdateManager2.prototype.kgfixOther.call(kgfixObject, 'abc');",
        "var G = GlideUpdateManager2;\nnew G()['kgfix' + 'Other']('abc');",
        "var um = new GlideUpdateManager2();\num[kgfixMethod]('abc');",
        "var { kgfixOther: f } = new GlideUpdateManager2();\nf('abc');",
        "function load(u) {\n  u.loadXML(kgfixXml);\n}\nload(new GlideUpdateManager2());",
      ],
      neighbour: [
        "return new GlideUpdateSet().get();",
        "var us = new GlideUpdateSet();\nvar id = us.get();\nreturn id;",
        "var gr = new GlideRecord('incident');\nif (gr.get('abc')) new GlideUpdateManager2().saveRecord(gr);",
        "var um = new GlideUpdateManager2();\nvar gr = new GlideRecord('incident');\nif (gr.get('abc')) um.saveRecord.call(um, gr);",
        "function save(u, r) {\n  u.saveRecord(r);\n}\nsave(new GlideUpdateManager2(), kgfixRecord);",
        "kgfixParser().loadXML('<xml/>');",
      ],
    },
    fallback: {
      refused: [
        "var us = new GlideUpdateSet();\nus.create('x');",
        "new GlideUpdateSet().complete('abc');",
        // FIX-114: GlideUpdateManager2, also in a script that names both classes, and where the
        // class or its object goes where the scan does not follow it.
        "new GlideUpdateManager2().loadXML(kgfixXml);",
        "var um = new GlideUpdateManager2();\nvar f = um.kgfixOther;\nf('abc');",
        "var um = new GlideUpdateManager2();\num.kgfixOther.call(um, 'abc');",
        "GlideUpdateManager2.prototype.kgfixOther.call(kgfixObject, 'abc');",
        "var id = new GlideUpdateSet().get();\nfunction load(u) {\n  u.loadXML(kgfixXml);\n}\nload(kgfixMake('GlideUpdateManager2 ' + id));",
        "var G = GlideUpdateManager2;\nnew G().kgfixOther('abc');",
        "function go(u) {\n  u.kgfixOther('abc');\n}\nvar um = new GlideUpdateManager2();\ngo(um);",
        "with (new GlideUpdateManager2()) {\n  kgfixOther('abc');\n}",
      ],
      neighbour: [
        "return new GlideUpdateSet().get();",
        "var gr = new GlideRecord('incident');\nif (gr.get('abc')) new GlideUpdateManager2().saveRecord(gr);",
        "var gr, um;\num = new GlideUpdateManager2();\ngr = new GlideRecord('incident');\nif (um && gr.get('abc')) um.saveRecord(gr);",
        "kgfixParser().loadXML('<xml/>');",
      ],
    },
  },
  "update-set-classes": {
    analyzer: {
      refused: [
        // FIX-152: a class-word member of a value from code the analyzer does not see (also read by
        // reflection, or of a variable read before its own definition), which EXEC-UNMODELED's class
        // holds, in a script whose text names a class word: refused as the never list refuses it.
        ...SCOPED_UNSEEN.map(([, script]) => script),
        "var v = kgfixObject();\ngs.info(Reflect.get(v, 'CommitId'));\nif (Reflect.get(v, 'UpgradeMode') === 'x') gs.info('y');",
        "var v = kgfixObject();\ngs.info('commit ' + v.CommitId);\nif (v.UpgradeMode === 'x') gs.info(v.UpdateSetId);\nreturn { commit: v.CommitId, count: v.Commits.length };",
        "var v = kgfixObject();\nv.Commits.forEach(function (c) {\n  gs.info(c.id);\n});\nreturn v.commit();",
        "var push = kgfixPayload();\npush.Commits.forEach(function (c) {\n  gs.info(c.id);\n});\nreturn [push.Commit.Id, push.Commits.length];",
        "function show(c) {\n  return c.Commit + '';\n}\nreturn show(kgfixPayload);",
        "var o = { k: o.k };\nreturn o.k.UpdateSetMover;",
        "new SncBackoutHelper().backout('abc');",
        "var w = new GlideUpdateSetWorker();\nw.start();",
        "x_acme_tools.UpgradeRunner.run();",
        "var c = global['Commit' + 'Helper'];\nreturn c;",
        // Review round 1: a member of SNC, also through an alias, and a capitalised member of another known global.
        "new SNC.UpdateSetMover().move('abc');",
        "var S = SNC;\nnew S.BackoutRunner().run('abc');",
        "new JSUtil.UpgradeRunner().run();",
        // Review round 2: a namespace taken as a value (destructured, chosen by ?:, held in an object), and `this`.
        "var { UpdateSetMover: M } = SNC;\nnew M().move('abc');",
        "var ns = kgfixPick ? SNC : x_acme_tools;\nnew ns.UpdateSetMover().move('abc');",
        "var ns = { s: SNC };\nnew ns.s.BackoutRunner().run('abc');",
        "new this.UpdateSetMover().move('abc');",
        // Review round 3: a class-word member used as a class, also through a nested or a parameter's
        // pattern and Reflect.construct; a namespace through a spread or a lowercase name chosen by ?:.
        "var { tools: { UpdateSetMover: M } } = kgfixConfig();\nnew M().move('abc');",
        "function run({ BackoutRunner: B }) {\n  new B().run('abc');\n}\nrun(kgfixTools());",
        "Reflect.construct(kgfixTools().UpdateSetMover, ['abc']);",
        "var o = { ...SNC };\nnew o.UpdateSetMover().move('abc');",
        "var ns = kgfixPick ? SNC : x_acme_tools;\nnew ns.updateSetMover().move('abc');",
        // A rest element of a namespace and a parameter's namespace default count on any use.
        "var { ...rest } = SNC;\nreturn rest.UpdateSetMover;",
        "function pick({ BackoutRunner: B } = SNC) {\n  return B;\n}\nreturn pick();",
        // Review round 6: a namespace followed along any number of aliases, and the global object
        // the walk reaches after its use.
        `var a0 = SNC;\n${Array.from({ length: 20 }, (_, i) => `var a${i + 1} = a${i};`).join("\n")}\nreturn a20.UpdateSetMover;`,
        "function go() {\n  return a.UpdateSetMover;\n}\nvar a = this;\nreturn go();",
        // Review round 7: a namespace stored where the walk does not follow it.
        "var [{ UpdateSetMover: M }] = [SNC];\nreturn M;",
        // Review round 8: a namespace object (a local of one, a lower-case member) handed on.
        "var s = SNC;\nkgfixStore([s]);\nreturn kgfixLoad()[0].UpdateSetMover;",
        "kgfixStore(x_acme_tools.sets);\nreturn kgfixLoad().UpdateSetMover;",
        // FIX-112: a namespace's member read by reflection; a namespace thrown and caught.
        "new (Reflect.get(SNC, 'UpdateSetMover'))('abc');",
        "try {\n  throw SNC;\n} catch (e) {\n  kgfixRun(e.UpdateSetMover);\n}",
        // FIX-110: a class-word member of a value that may hold a class, on any use but data, in any
        // case: handed on, wrapped on its way to `new`, a static factory, built in lower case, read
        // in lower case from a holder of a namespace; a member of a tag's value, whose type exempts nothing.
        "var v = kgfixObject();\nkgfixRun(v.UpdateSetMover);\nreturn 1;",
        "var v = kgfixObject();\nnew (v.UpdateSetMover || kgfixFallback)().move('abc');",
        "var v = kgfixObject();\nv.UpdateSetMover.get('abc').move();",
        "var v = kgfixObject();\nnew v.updatesetmover().move('abc');",
        "var a = [SNC];\nkgfixRun(a[0].updatesetmover);",
        "var u = gs.getUser`kgfix`;\nkgfixRun(u.UpdateSetMover);\nreturn 1;",
      ],
      neighbour: [
        // Review round 8: a namespace's class or constant handed on is no namespace object, and a
        // lower-case class word is a method's name; realistic scoped-app shapes pass whole.
        "gs.info(x_acme_tools.KgfixConst.VERSION);\nvar p = JSON.parse('{}');\ngs.info(p.CommitId);\nreturn p.CommitId;",
        "kgfixStore(SNC);\nreturn kgfixTx().commit();",
        "var K = Object.extendsObject(x_acme_tools.kgfixBase, {\n  run: function (tx) {\n    return tx.commit();\n  },\n});\nreturn JSON.parse(kgfixText).CommitId;",
        ...SCOPED_SHAPES.map(([, script]) => script),
        // Review round 6: the same aliases of a value that is no namespace, and a cycle through a literal's key.
        `var a0 = JSON.parse(kgfixText);\n${Array.from({ length: 20 }, (_, i) => `var a${i + 1} = a${i};`).join("\n")}\nreturn a20.UpdateSetMover;`,
        // Review round 7: an array of values that are no namespace, and a namespace's members stored
        // in an array with no class word read.
        "var rows = [JSON.parse(kgfixText)];\nreturn rows[0].UpdateSetId;",
        "var steps = [x_acme_tools.StepOne, x_acme_tools.StepTwo];\nreturn steps.length;",
        "var o = { CommitCount: 0 };\no.CommitCount++;\nreturn o.CommitCount;",
        // Review round 3: class-word members read as data, never used as classes.
        "var t = JSON.parse(kgfixText);\nreturn t.CommitId;",
        "return A4S.params.UpgradeTarget;",
        "var updateSetCount = 0;\nvar commit = { upgrade: true };\nreturn updateSetCount + (commit.upgrade ? 1 : 0);",
        "return gs.getMessage('Upgrade done');",
        "var us = new GlideUpdateSet();\nreturn us.get();",
        "var Commit = Class.create();\nCommit.prototype = { run: function () {} };\nreturn new Commit().run();",
        "var u = new SNC.KgfixRecordHelper();\nreturn u.run(JSUtil.notNil(gs.getProperty('x_acme.upgrade_note')));",
        // FIX-110: data reads (a string, a comparison, a log call, an ECMAScript method, the script's
        // own result), a lower-case method, a record's or the user's fields, parsed data and the run's
        // parameters handed on, and the script's own member of its class.
        "var gr = new GlideRecord('x_acme_deploy');\ngr.get('abc');\nkgfixRun(gr.u_commit_id);\nreturn String(gr.u_upgrade_target);",
        "var p = JSON.parse(A4S.params.kgfixText || '{}');\nkgfixRun(p.CommitId, A4S.params.UpgradeTarget);",
        "var R = Class.create();\nR.prototype = {\n  initialize: function (m) {\n    this.UpgradeMode = m;\n  },\n  mode: function () {\n    return this.UpgradeMode;\n  },\n};\nreturn new R('x').mode();",
        "var u = gs.getUser();\nkgfixRun(u.UpdateSetMover);\nreturn 1;",
        // FIX-152: the same data reads of parsed data, which no form of EXEC-UNMODELED's class reads.
        "var p = JSON.parse(kgfixText);\ngs.info('commit ' + p.CommitId);\nif (p.UpgradeMode === 'x') gs.info(p.UpdateSetId);\nreturn { commit: p.CommitId, count: p.Commits.length };",
        "var p = JSON.parse(kgfixText);\np.Commits.forEach(function (c) {\n  gs.info(c.id);\n});\nreturn p.Commits.length;",
      ],
    },
    fallback: {
      refused: [
        // FIX-152: a class-word member of a value from code the scan does not see (also read by
        // reflection, or of a tag's value), which EXEC-UNMODELED's class holds, in a script whose text
        // names a class word: refused as the never list refuses it.
        "var v = kgfixObject();\ngs.info('commit ' + v.CommitId);\nif (v.UpgradeMode === 'x') gs.info(v.UpdateSetId);\nreturn { commit: v.CommitId, count: v.Commits.length };",
        "var v = kgfixObject();\ngs.info(Reflect.get(v, 'CommitId'));\nif (Reflect.get(v, 'UpgradeMode') === 'x') gs.info('y');",
        "var v = kgfixObject();\nvar kgfixF = () => {\n  var kgfixalias;\n  kgfixalias = v.CommitId;\n  gs.info(kgfixalias);\n};",
        "var v = kgfixObject();\nvar g = [kgfixGlobal()];\ng[A4S.params.kgfixName] = 1;\nreturn String(v.UpdateSetMover);",
        "var v = kgfixObject();\nvar g = {};\ng[A4S.params.kgfixName] = 1;\nreturn String(v.UpdateSetMover);",
        "gs.info(kgfixTag`kgfix`.UpdateSetMover);",
        "new SncBackoutHelper().backout('abc');",
        "var w = new GlideUpdateSetWorker();\nw.start();",
        "new SNC.UpdateSetMover().move('abc');",
        "new JSUtil.UpgradeRunner().run();",
        // Review round 2: a local alias of a namespace, and a class destructured from one.
        "var s = SNC;\nnew s.UpdateSetMover().move('abc');",
        "var { UpdateSetMover: M } = SNC;\nnew M().move('abc');",
        // Review round 3: a nested pattern, a destructuring assignment, a class use of a call's member.
        "var { a: { UpdateSetMover: M } } = { a: SNC };\nnew M().move('abc');",
        "var M;\n({ UpdateSetMover: M } = SNC);\nnew M().move('abc');",
        "new (kgfixTools().UpdateSetMover)('abc');",
        // `this` outside a function, a lowercase name inside `with (SNC)`, a namespace's default.
        "return this.UpdateSetMover;",
        "with (SNC) {\n  var m = updatesetmover;\n}\nreturn m;",
        "function pick({ T } = SNC) {\n  return T.BackoutRunner;\n}\nreturn pick();",
        "var s = SNC;\nvar t = s;\nreturn t.UpdateSetMover;",
        // Review round 6: a member past the chain the scan reads, and a pattern longer than it reads.
        "return SNC.a.b.c.d.e.f.g.h.i.UpdateSetMover;",
        `var { /*${"x".repeat(2100)}*/ UpdateSetMover: M } = SNC;\nreturn M;`,
        // Review round 7: a literal key of an operand that spells a namespace, and an operand longer
        // than the look back.
        "return SNC['k']['UpdateSetMover'];",
        `return SNC${Array.from({ length: 20 }, (_, i) => `['k${i}']`).join("")}.UpdateSetMover;`,
        // FIX-112: a namespace's member read by reflection.
        "new (Reflect.get(SNC, 'UpdateSetMover'))('abc');",
        // Review round 8: a value, a `with` object and a pattern's computed key read whole, however long.
        `var t = '${"x".repeat(2100)}' || SNC;\nreturn t.UpdateSetMover;`,
        `with ('${"x".repeat(2100)}' && SNC) {\n  var m = updatesetmover;\n}\nreturn m;`,
        `var { ['${"x".repeat(2100)}' + kgfixK]: X } = SNC;\nreturn X.UpdateSetMover;`,
        // FIX-110: on any use but data, in any case; `?:` on its way to `new`; `this` in a function; a
        // member of a tag's value.
        "var v = kgfixObject();\nkgfixRun(v.UpdateSetMover);",
        "var v = kgfixObject();\nnew (kgfixPick ? v.UpdateSetMover : kgfixFallback)();",
        "var v = kgfixObject();\nnew v.updatesetmover().move('abc');",
        "function kgfixScope() {\n  kgfixRun(this.UpdateSetMover);\n}",
        "kgfixRun(kgfixTag`kgfix`.UpdateSetMover);",
      ],
      neighbour: [
        `var t = '${"x".repeat(2100)}' || kgfixObject();\nreturn t.Commits.length;`,
        "return kgfixObject().a.b.c.d.e.f.g.h.i.length;",
        `var { /*${"x".repeat(2100)}*/ rows: r } = kgfixObject();\nreturn r.length;`,
        "var data = JSON.parse(kgfixText);\nreturn data.UpdateSetId;",
        "return A4S.params.UpgradeTarget;",
        "var push = JSON.parse(kgfixText);\npush.Commits.forEach(function (c) {\n  gs.info(c.id);\n});\nreturn push.Commits.length;",
        "var R = Class.create();\nR.prototype = {\n  initialize: function (m) {\n    this.UpgradeMode = m;\n  },\n};\nreturn R;",
        "var updateSetCount = 0;\nvar commit = { upgrade: true };\nreturn updateSetCount;",
        "return gs.getMessage('Upgrade done');",
        "var u = new SNC.KgfixRecordHelper();\nreturn u.run('abc');",
        // FIX-110: data reads, a lower-case method, a record's fields and parsed data handed on, a
        // tag's member read as data.
        "var gr = new GlideRecord('x_acme_deploy');\ngr.get('abc');\nkgfixRun(gr.u_commit_id);",
        "var p = JSON.parse(kgfixText);\nkgfixRun(p.CommitId);",
        "function show(tx) {\n  return tx.commit();\n}",
        // FIX-152: the same data reads of parsed data, which no form of EXEC-UNMODELED's class reads.
        "var p = JSON.parse(kgfixText);\ngs.info('commit ' + p.CommitId);\nif (p.UpgradeMode === 'x') gs.info(p.UpdateSetId);\nreturn { commit: p.CommitId, count: p.Commits.length };",
        "var o = {};\no['kgfix'] = 1;\nreturn String(JSON.parse(kgfixText).UpdateSetId);",
      ],
    },
  },
};

CASES["tableutils-drop"] = {
  analyzer: {
    refused: [
      "new TableUtils('x_acme_tmp').drop('x_acme_tmp');",
      "var t = 'x_acme_tmp';\nnew TableUtils(t).dropTableAndExtensions(t);",
      "var tu = new global.TableUtils('x_acme_tmp');\nvar again = tu;\nagain.dropAndClean('x_acme_tmp');",
      "var tu = new TableUtils('x_acme_tmp');\ntu['dr' + 'op']('x_acme_tmp');",
      "TableUtils.prototype.drop.call(new TableUtils('x_acme_tmp'), 'x_acme_tmp');",
    ],
    neighbour: ["return new TableUtils('x_acme_tmp').tableExists();", "var list = { drop: function (n) { return n; } };\nreturn list.drop('x_acme_tmp');"],
  },
};

CASES["unresolved-table"] = {
  analyzer: {
    refused: [
      "var gr = new GlideRecord(A4S.params.t);\ngr.addQuery('active', false);\ngr.query();\nwhile (gr.next()) {\n  gr.deleteRecord();\n}",
      "function open(t) {\n  return new GlideRecord(t);\n}\nvar gr = open('x_acme_request');\ngr.initialize();\ngr.insert();",
      "new GlideQuery(A4S.params.t).where('active', false).updateMultiple({ active: true });",
    ],
    neighbour: [
      "var gr = new GlideRecord('x_acme_request');\ngr.addQuery('active', false);\ngr.query();\nwhile (gr.next()) {\n  gr.deleteRecord();\n}",
      "var gr = new GlideRecord(A4S.params.t);\ngr.setLimit(1);\ngr.query();\nreturn gr.hasNext();",
      "function close(r) {\n  r.update();\n}\nvar gr = new GlideRecord('x_acme_request');\nif (gr.get('abc')) close(gr);",
    ],
  },
  fallback: {
    refused: [
      "var gr = new GlideRecord(A4S.params.t);\ngr.query();\nwhile (gr.next()) {\n  gr.deleteRecord();\n}",
      "function close(r) {\n  r.update();\n}\nvar gr = new GlideRecord('x_acme_request');\nif (gr.get('abc')) close(gr);",
    ],
    neighbour: [
      "var gr = new GlideRecord('x_acme_request');\ngr.query();\nwhile (gr.next()) {\n  gr.deleteRecord();\n}",
      "var gr = new GlideRecord(A4S.params.t);\ngr.query();\nreturn gr.hasNext();",
    ],
  },
};

for (const [id, cases] of Object.entries(BEFORE_CASES)) CASES[id].before = cases;

/**
 * Whether a place applies a matcher of a row by the row's scope: a place with `everywhereOnly`
 * applies no row of scope `frame` (B-036), and the `calls` of a row of scope `frame` only a place
 * with `frameCalls: true` (B-035, B-947): the analyzer. Its text scan matches the calls of the rows of
 * scope `everywhere` (B-259); in a frame a script it judges is refused whole (B-967). A place's
 * `applies` names the kinds it reads (B-259).
 */
const applies = (row, matcher, place) =>
  !(place.everywhereOnly && row.scope === "frame") && !(row.scope === "frame" && matcher.calls !== undefined && place.frameCalls !== true);

/** A concrete name a pattern matches: the name, or the prefix with a synthetic tail. */
const nameOf = (pattern) => (pattern.endsWith("*") ? `${pattern.slice(0, -1)}x_acme` : pattern);

/** A field a matcher narrowed to fields takes: its first field, or a name that holds its first part (FIX-274); none for another matcher. */
const fieldOf = (matcher) => matcher.fields?.[0] ?? (matcher.fieldsContaining ? `u_${matcher.fieldsContaining[0]}_kgfix` : undefined);

const BODY = {
  insert: "gr.initialize();\ngr.insert();",
  update: "gr.get('abc');\ngr.update();",
  delete: "gr.addQuery('sys_created_on', '<', gs.daysAgoStart(30));\ngr.deleteMultiple();",
};

export {
  BEFORE_CASES,
  BODY,
  CASES,
  FRAME,
  ORDINARY_WRITES,
  PLACES,
  RECORD_KEYS,
  READ_IDIOMS,
  RHINO,
  SCOPED_SHAPES,
  SCOPED_UNSEEN,
  VAULT,
  applies,
  assertRefused,
  contextOf,
  fieldOf,
  flagsOf,
  judge,
  nameOf,
  recordsSeed,
  table,
};
