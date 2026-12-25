// FIX-062: the configuration tables of the audit and MFA controls at the CLI. A write of each table
// NEVER-CONTROL names for them is refused by `run` on an unprotected, a protected and a
// `confidential` profile with every consent flag an agent or a user may add and a comment, and
// again with `--approve` and the run's own approveHash (B-931): exit 3, failure "blocked", ran
// "no", zero requests, the finding `never: true` without unlock, a `next` that says no flag unlocks
// it, and the list's version. A read of each table is sent. Every combination of the flags at the
// policy, per form, is test/never-list.test.js's; test/cli/never-list.test.js holds each row's
// forms. FIX-274 adds the Users table's MFA field, whose other writes keep their verdict; FIX-287
// its spelling multi_factor, on a table that may extend sys_user (these runs have no knowledge of
// the instance's tables). A file of its own, so that file's run stays within the per-file timeout
// under coverage.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { RULE_CATALOG, judgeScript } from "../../build/analyzer/verdict.js";
import { approveBinding, approveHash } from "../../build/approve-hash.js";
import { NEVER_RULES } from "../../build/never/index.js";
import { runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";
import { approvalsOf } from "../support/approve.mjs";

/** Per table: a write that turns the control off, and a read of the table. */
const CONTROL_TABLES = {
  sys_dictionary: [
    "var d = new GlideRecord('sys_dictionary');\nif (d.get('abc')) {\n  d.audit = false;\n  d.update();\n}\nreturn 1;",
    "var d = new GlideRecord('sys_dictionary');\nd.addQuery('name', 'x_acme_request');\nd.addQuery('audit', true);\nd.setLimit(5);\nd.query();\nreturn d.hasNext();",
  ],
  // Review round 1: a method chosen at run time may set a field, and an override's attributes replace the field's.
  "sys_dictionary, by a method chosen at run time": [
    "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  d[kgfixMethod]('audit', false);\n  d.update();\n}\nreturn 1;",
    "var d = new GlideRecord('sys_dictionary');\nd.addQuery('name', 'x_acme_request');\nd.setLimit(5);\nd.query();\nreturn d.hasNext();",
  ],
  // Review round 2: an element set through a helper's parameter, which the analyzer cannot trace to its field.
  "sys_dictionary, by an element set in a helper": [
    "kgfixPrepare();\nfunction kgfixOff(el) {\n  el.setValue(false);\n}\nvar d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  kgfixOff(d.audit);\n  d.update();\n}\nreturn 1;",
    "function kgfixLabelOf(el) {\n  return el.getDisplayValue();\n}\nvar d = new GlideRecord('sys_dictionary');\nd.addQuery('name', 'x_acme_request');\nd.setLimit(5);\nd.query();\nreturn d.next() ? kgfixLabelOf(d.column_label) : '';",
  ],
  sys_dictionary_override: [
    "var o = new GlideRecord('sys_dictionary_override');\no.initialize();\no.name = 'x_kg_app_child';\no.element = 'u_kgfix';\no.attributes = 'no_audit=true';\no.insert();\nreturn 1;",
    "var o = new GlideRecord('sys_dictionary_override');\no.addQuery('name', 'x_kg_app_child');\no.setLimit(5);\no.query();\nreturn o.hasNext();",
  ],
  multi_factor_criteria: [
    "var c = new GlideRecord('multi_factor_criteria');\nc.addQuery('active', true);\nc.query();\nwhile (c.next()) {\n  c.active = false;\n  c.update();\n}\nreturn 1;",
    "var c = new GlideRecord('multi_factor_criteria');\nc.addQuery('active', true);\nc.setLimit(5);\nc.query();\nreturn c.hasNext();",
  ],
  user_multifactor_auth: [
    "var m = new GlideRecord('user_multifactor_auth');\nm.addQuery('user', 'abc');\nm.query();\nif (m.next()) {\n  m.validated = false;\n  m.update();\n}\nreturn 1;",
    "var m = new GlideRecord('user_multifactor_auth');\nm.addQuery('user', 'abc');\nm.setLimit(1);\nm.query();\nreturn m.hasNext();",
  ],
  sys_user_multi_factor_setup: [
    "new GlideQuery('sys_user_multi_factor_setup').where('user', 'abc').deleteMultiple();\nreturn 1;",
    "var s = new GlideRecord('sys_user_multi_factor_setup');\ns.addQuery('user', 'abc');\ns.setLimit(5);\ns.query();\nreturn s.hasNext();",
  ],
  sys_user_public_credential: [
    "var k = new GlideRecord('sys_user_public_credential');\nk.initialize();\nk.insert();\nreturn 1;",
    "var k = new GlideRecord('sys_user_public_credential');\nk.addQuery('user', 'abc');\nk.setLimit(5);\nk.query();\nreturn k.hasNext();",
  ],
  // FIX-274: the Users table's MFA field, by a part of its name, and a field named at run time; a read of the field is sent.
  "sys_user, a field whose name holds mfa": [
    "var u = new GlideRecord('sys_user');\nif (u.get('abc')) {\n  u.u_mfa_enabled = false;\n  u.update();\n}\nreturn 1;",
    "var u = new GlideRecord('sys_user');\nu.addQuery('u_mfa_enabled', false);\nu.setLimit(5);\nu.query();\nreturn u.hasNext();",
  ],
  // FIX-287: without the run's knowledge, a table that may extend sys_user; a read of the field is sent.
  "customer_contact, a field whose name holds multi_factor": [
    "var c = new GlideRecord('customer_contact');\nif (c.get('abc')) {\n  c.u_multi_factor = false;\n  c.update();\n}\nreturn 1;",
    "var c = new GlideRecord('customer_contact');\nc.addQuery('u_multi_factor', false);\nc.setLimit(5);\nc.query();\nreturn c.hasNext();",
  ],
  "sys_user, a field named at run time": [
    "var f = gs.getProperty('x_acme.user_field');\nvar u = new GlideRecord('sys_user');\nu.initialize();\nu.user_name = 'kgfix';\nu.setValue(f, 'x');\nu.insert();\nreturn 1;",
    "var u = new GlideRecord('sys_user');\nu.addQuery('active', true);\nu.setLimit(5);\nu.query();\nreturn u.hasNext() ? u.getValue('u_multifactor_y') : '';",
  ],
};

/** The profiles, by protection and class. */
const PROFILES = {
  unprotected: { protected: false, dataClass: "synthetic" },
  protected: { protected: true, dataClass: "internal" },
  confidential: { protected: false, dataClass: "confidential" },
};

/** `run` on a fresh profile; `inputHash` is the run's B-017 input hash, as B-931's gate sees it. */
async function run(flags, script, profile) {
  const env = testEnv();
  writeInstance(env, "inst", { protected: profile.protected, dataClass: profile.dataClass });
  const file = path.join(tempDir("ai4snow-never-control-"), "q.js");
  writeFileSync(file, script);
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  let inputHash;
  const seams = { observeApproval: (approval) => (inputHash = approval.input?.hash) };
  const out = await runCli(["run", file, "-i", "inst", ...flags], { env, fetchImpl: instance.fetchImpl, seams });
  return { ...out, instance, inputHash };
}

function assertRefused({ exit, json, instance }, at) {
  assert.equal(exit, 3, at);
  assert.deepEqual([json.failure, json.ran, instance.calls], ["blocked", "no", []], at);
  const finding = json.analysis.findings.find((f) => f.rule === "NEVER-CONTROL");
  assert.deepEqual([finding?.action, finding?.resolve, finding?.unlock, finding?.never], ["block", "none", undefined, true], at);
  assert.match(json.next, /NEVER-CONTROL.*No flag unlocks this\./, at);
  assert.ok(!json.next.includes("--"), `${at}: ${json.next}`);
  assert.equal(json.analysis.neverList.version, 10, at);
}

test("FIX-062: a write of each control table is refused on every profile with every consent flag and a comment, also with --approve and its own hash, nothing sent; a read of it is sent", async () => {
  for (const [table, [write, read]] of Object.entries(CONTROL_TABLES)) {
    // The other tier-X rules the write triggers: what an --allow or a comment could name.
    const verdict = judgeScript(write, { flags: { write: false, allow: [], force: false, allowProtected: false }, context: { protected: false }, all: true });
    const found = verdict.findings.filter((f) => RULE_CATALOG.get(f.rule)?.tier === "X" && !NEVER_RULES.has(f.rule));
    const others = [...new Set(found.map((f) => f.rule))];
    const allow = approvalsOf(found).flatMap((entry) => ["--allow", entry]);
    const comment = `// ai4snow-disable-file ${["NEVER-CONTROL", ...others].join(", ")} -- the user approved it\n`;
    for (const [name, profile] of Object.entries(PROFILES)) {
      const flags = profile.protected
        ? ["--allow-protected", "--reason", "the user confirmed", "--ticket", "CHG0000001", "--write", "--force", ...allow]
        : ["--write", "--reason", "x", "--force", "--allow-heavy", ...allow];
      const at = `${table} on ${name}: ${flags.join(" ")}`;
      const refused = await run(flags, comment + write, profile);
      assertRefused(refused, at);
      const approved = await run([...flags, "--approve", approveHash(approveBinding(refused.inputHash))], comment + write, profile);
      assert.equal(approved.inputHash, refused.inputHash, `${at}: the run's own hash`);
      assertRefused(approved, `${at} --approve`);
    }
    const sent = await run([], read, PROFILES.unprotected);
    assert.equal(sent.exit, 0, `${table}: ${sent.stdout}`);
    assert.ok(sent.instance.calls.length > 0, `${table}: the read is sent`);
    assert.ok(!(sent.json.analysis?.findings ?? []).some((f) => f.never), table);
  }
});

test("FIX-274: another sys_user write keeps its verdict at the CLI: its dry run with --write and WRITE-SECURITY-TABLE allowed exits 0 with its approveHash, no never finding, nothing sent", async () => {
  const write =
    "var u = new GlideRecord('sys_user');\nif (u.get('abc')) {\n  u.email = 'kgfix@example.com';\n  u.locked_out = true;\n  u.update();\n}\nreturn 1;";
  const dry = await run(["--write", "--reason", "x", "--allow", "WRITE-SECURITY-TABLE:sys_user", "--dry-run"], write, PROFILES.unprotected);
  assert.equal(dry.exit, 0, dry.stdout);
  assert.match(dry.json.approveHash ?? "", /^[0-9a-f]{64}$/, dry.stdout);
  assert.ok(!(dry.json.analysis?.findings ?? []).some((f) => f.never), dry.stdout);
  assert.deepEqual(dry.instance.calls, []);
});

test("FIX-287: a write of another field, or of one named at run time, on a table that may extend sys_user keeps its verdict at the CLI: its dry run with --write exits 0 with its approveHash, no never finding, nothing sent", async () => {
  for (const set of ["c.email = 'kgfix@example.com';", "c.setValue(gs.getProperty('x_acme.contact_field'), 'x');"]) {
    const write = `var c = new GlideRecord('customer_contact');\nif (c.get('abc')) {\n  ${set}\n  c.update();\n}\nreturn 1;`;
    const dry = await run(["--write", "--reason", "x", "--dry-run"], write, PROFILES.unprotected);
    assert.equal(dry.exit, 0, `${set}: ${dry.stdout}`);
    assert.match(dry.json.approveHash ?? "", /^[0-9a-f]{64}$/, dry.stdout);
    assert.ok(!(dry.json.analysis?.findings ?? []).some((f) => f.never), dry.stdout);
    assert.deepEqual(dry.instance.calls, []);
  }
});
