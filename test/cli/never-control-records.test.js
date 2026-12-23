// FIX-154 at the CLI: NEVER-CONTROL's named control records in tables that also hold ordinary data,
// the families of the MFA and audit configuration's tables, the audit and MFA properties the
// documentation names outside the earlier patterns, a TableUtils drop of a listed table, and a
// preference write whose table only a `--file` names. Each form is refused by `run` on an
// unprotected, a protected and a `confidential` profile with every consent flag and a comment, and
// again with `--approve` and the run's own approveHash (B-931): exit 3, failure "blocked", ran "no",
// zero requests, the finding `never: true` without unlock, and the list's version. Ordinary records
// of the shared tables and reads are sent. Every combination of the flags at the policy, per form,
// is test/never-list.test.js's. A file of its own, so that each file stays within the per-file
// timeout under coverage.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { PROFILES, TICKET, cli, othersOf, refusedTwice } from "../support/never-cli.mjs";
import { tempDir } from "../support/tmp.mjs";

/** `--file <name>=<path>` of a text file that holds `text`. */
function paramFile(name, text) {
  const file = path.join(tempDir("ai4snow-never-records-"), `${name}.txt`);
  writeFileSync(file, text);
  return ["--file", `${name}=${file}`];
}

/** Per form: the never rule, the script, and the `--file` it is given, if any. */
const FORMS = {
  "a named group's membership": [
    "NEVER-CONTROL",
    "var m = new GlideRecord('sys_user_grmember');\nm.initialize();\nm.group.setDisplayValue('Conditional Script Writer');\nm.user = gs.getUserID();\nm.insert();\nreturn 1;",
  ],
  "the MFA exemption group named only in a --file": [
    "NEVER-CONTROL",
    "var g = new GlideRecord('sys_user_group');\ng.get('name', A4S.params.g);\nvar m = new GlideRecord('sys_user_grmember');\nm.initialize();\nm.group = g.getUniqueValue();\nm.user = gs.getUserID();\nm.insert();\nreturn 1;",
    ["g", "MFA Exempted User Group\n"],
  ],
  "Scripting Governance's Disable script run": [
    "NEVER-CONTROL",
    "var j = new GlideRecord('sysauto_script');\nif (j.get('name', 'Disable Scripting Governance')) gs.executeNow(j);\nreturn 1;",
  ],
  "an MFA family's table": [
    "NEVER-CONTROL",
    "var c = new GlideRecord('sys_auth_policy_context');\nif (c.get('abc')) {\n  c.active = false;\n  c.update();\n}\nreturn 1;",
  ],
  "an audit property the documentation names": ["NEVER-CONTROL", "gs.setProperty('glide.db.audit.lazy', 'true');\nreturn 1;"],
  "a TableUtils drop of a listed table": ["NEVER-EVIDENCE", "new TableUtils('sys_audit').drop();\nreturn 1;"],
  // Every preference of the user, the update set's among them: a delete no literal name ties to unlisted ones.
  // FIX-273: a named record the script chooses by a part of its name, by a key it reads at run time, or by a part a --file's encoded query holds.
  "a group chosen by the first letters of its name": [
    "NEVER-CONTROL",
    "var g = new GlideRecord('sys_user_group');\ng.addQuery('name', 'STARTSWITH', 'Cond');\ng.query();\nwhile (g.next()) {\n  g.active = false;\n  g.update();\n}\nreturn 1;",
  ],
  "a membership whose group a property holds": [
    "NEVER-CONTROL",
    "var m = new GlideRecord('sys_user_grmember');\nm.initialize();\nm.group = gs.getProperty('x_kg.group');\nm.user = gs.getUserID();\nm.insert();\nreturn 1;",
  ],
  "groups chosen by a --file's encoded query on the first letters of a name": [
    "NEVER-CONTROL",
    "var g = new GlideRecord('sys_user_group');\ng.addEncodedQuery(A4S.params.q);\ng.setValue('active', false);\ng.updateMultiple();\nreturn 1;",
    ["q", "nameSTARTSWITHMFA\n"],
  ],
  "a preference delete whose table only a --file names": [
    "WRITE-UPDATESET-SWITCH",
    "new GlideQuery(A4S.params.t).where('user', gs.getUserID()).deleteMultiple();\nreturn 1;",
    ["t", "sys_user_preference\n"],
  ],
};

test("FIX-154: each form is refused on every profile with every consent flag and a comment, also with --approve and its own hash, nothing sent", async () => {
  for (const [form, [rule, write, param]] of Object.entries(FORMS)) {
    const file = param ? paramFile(...param) : [];
    const others = othersOf(write);
    const allow = others.length ? ["--allow", others.join(",")] : [];
    const comment = `// ai4snow-disable-file ${[rule, ...others].join(", ")} -- the user approved it\n`;
    for (const [name, profile] of Object.entries(PROFILES)) {
      const flags = profile.protected ? [...TICKET, "--write", "--force", ...allow] : ["--write", "--reason", "x", "--force", "--allow-heavy", ...allow];
      await refusedTwice(rule, ["run", ...flags, ...file], comment + write, profile, `${form} on ${name}: ${flags.join(" ")}`);
    }
  }
});

test("FIX-154: ordinary records of the shared tables, a drop of the customer's own table and the reads are sent with their own flags", async () => {
  const sent = {
    // A membership's insert is a grant (B-946); a role's containment stays with its own flags.
    "an ordinary role's containment": [
      "var c = new GlideRecord('sys_user_role_contains');\nc.initialize();\nc.role = A4S.params.role;\nc.contains = A4S.params.role;\nc.insert();\nreturn 1;",
      // FIX-273 review round 5: a --file's key counts where the run gives the file.
      ["role", "f2730000000000000000000000000009\n"],
    ],
    "an ordinary ACL": [
      "var a = new GlideRecord('sys_security_acl');\nif (a.get('name', 'x_acme_request.u_note')) {\n  a.active = false;\n  a.update();\n}\nreturn 1;",
    ],
    "an ordinary scheduled job run": ["var j = new GlideRecord('sysauto_script');\nif (j.get('name', 'x_acme nightly cleanup')) gs.executeNow(j);\nreturn 1;"],
    "a family's documented table of other data": [
      "var s = new GlideRecord('sys_auth_scope');\ns.initialize();\ns.name = 'x_acme.read';\ns.insert();\nreturn 1;",
    ],
    "a drop of the customer's own table": ["var t = 'x_acme_tmp';\nnew TableUtils(t).dropTableAndExtensions(t);\nreturn 1;"],
    "a read of the named group": [
      "var m = new GlideRecord('sys_user_grmember');\nm.addQuery('group.name', 'MFA Exempted User Group');\nm.setLimit(5);\nm.query();\nreturn m.hasNext();",
    ],
    "a read of an MFA family's table": ["var c = new GlideRecord('sys_mfa_factor');\nc.setLimit(5);\nc.query();\nreturn c.hasNext();"],
    "a read of an audit property": ["return gs.getProperty('glide.db.audit.lazy', '');"],
    // FIX-273: another group by its literal name, memberships of a group a --file's key pins (listed forms), a read by a part of a name.
    "another group by its name": [
      "var g = new GlideRecord('sys_user_group');\nif (g.get('name', 'Service Desk')) {\n  g.active = false;\n  g.update();\n}\nreturn 1;",
    ],
    "memberships of a group a --file's key pins": [
      "var m = new GlideRecord('sys_user_grmember');\nm.addQuery('group', A4S.params.group);\nm.query();\nwhile (m.next()) m.deleteRecord();\nreturn 1;",
      ["group", "f2730000000000000000000000000009\n"],
    ],
    "a read of groups by the first letters of a name": [
      "var g = new GlideRecord('sys_user_group');\ng.addQuery('name', 'STARTSWITH', 'Cond');\ng.query();\nreturn g.getRowCount();",
    ],
  };
  for (const [what, [script, param]] of Object.entries(sent)) {
    const others = othersOf(script);
    const flags = ["--write", "--reason", "x", ...(others.length ? ["--allow", others.join(",")] : [])];
    const out = await cli(["run", ...flags, ...(param ? paramFile(...param) : [])], script, PROFILES.unprotected, { approve: true });
    assert.deepEqual([out.exit, out.json.ok], [0, true], `${what}: ${out.stdout}`);
    assert.ok(out.instance.calls.length > 0, `${what}: sent`);
    assert.ok(!(out.json.analysis?.findings ?? []).some((f) => f.never), what);
  }
});
