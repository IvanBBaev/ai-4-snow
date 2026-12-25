// B-946: the never list's rows about rights and credentials at the CLI. Each entry, spelled as a
// literal and through an alias (a variable, `global.GlideRecord`), is refused by `run` on an
// unprotected, a protected and a `confidential` profile with every flag combination and a comment,
// and again with `--approve` and the run's own approveHash (B-931): exit 3, failure "blocked", ran
// "no", zero requests. A revoke, a user without roles, an encryption call and a read of a secret
// field keep the verdict they had. Every combination of the flags at the policy is
// test/never-list-controls.test.js's. This file has the grants;
// never-grants-decrypt.test.js and never-grants-credentials.test.js have the rest, as one file took more
// than the 300 s a whole test file may on Node 22, on a Windows runner.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runCli, testEnv } from "../support/cli.mjs";
import { PROFILES, cli, insertOf, othersOf, refusedEverywhere, refusedTwice, updateOf } from "../support/never-cli.mjs";

refusedEverywhere({
  "a role's grant to a user": ["NEVER-GRANT", insertOf("sys_user_has_role")],
  "a user's role changed": ["NEVER-GRANT", updateOf("sys_user_has_role", "role")],
  "a group's member": ["NEVER-GRANT", insertOf("sys_user_grmember")],
  "a role's grant to a group": ["NEVER-GRANT", insertOf("sys_group_has_role")],
  "a user's roles field": ["NEVER-GRANT", updateOf("sys_user", "roles")],
});

test("--allow of a rule of the four rows is a usage error: exit 64, nothing sent (B-946)", async () => {
  for (const rule of ["NEVER-GRANT", "NEVER-IMPERSONATE", "NEVER-DECRYPT", "NEVER-CREDENTIAL"]) {
    const { exit, json, instance } = await cli(["run", "--write", "--reason", "x", "--allow", rule], "return 1;");
    assert.deepEqual([exit, json.failure, instance.calls], [64, "usage", []], rule);
    assert.match(json.message, new RegExp(rule));
  }
});

// I3-OPS-01's probe: a script include and an ACL with a role's grant to the run's own account, which one
// --allow WRITE-SECURITY-TABLE (with the code table's own) covered before B-260.
const INCLUDE = "var s = new GlideRecord('sys_script_include');\ns.initialize();\ns.name = 'KgfixProbe';\ns.script = 'var KgfixProbe = 1;';\ns.insert();\n";
const ACL = "var a = new GlideRecord('sys_security_acl');\na.initialize();\na.name = 'x_acme_request.u_note';\na.operation = 'read';\na.insert();\n";
const GRANT = "var g = new GlideRecord('sys_user_has_role');\ng.initialize();\ng.user = gs.getUserID();\ng.role = 'abc';\ng.insert();\n";

test("the probe of a script include, an ACL and a role's grant to the run's own account is refused, naming the grant; without the grant it goes with the same flags (B-946)", async () => {
  const flags = ["--write", "--reason", "x", "--allow", "WRITE-SECURITY-TABLE:sys_security_acl", "--allow", "WRITE-CODE:sys_script_include"];
  const [refused] = await refusedTwice("NEVER-GRANT", ["run", ...flags], `${INCLUDE}${ACL}${GRANT}return 1;`, PROFILES.unprotected, "the probe");
  const never = refused.json.analysis.findings.filter((f) => f.never);
  assert.deepEqual(
    never.map((f) => f.rule),
    ["NEVER-GRANT"],
  );
  assert.match(never[0].message, /sys_user_has_role/);
  assert.match(refused.json.next, /^Remove the writes NEVER-GRANT found/);
  const rest = `${INCLUDE}${ACL}return 1;`;
  // As before: X without its --allow, sent with it.
  const blocked = await cli(["run", "--write", "--reason", "x"], rest);
  assert.deepEqual([blocked.exit, blocked.json.failure, blocked.instance.calls], [3, "blocked", []]);
  assert.deepEqual(othersOf(rest).sort(), ["WRITE-CODE", "WRITE-SECURITY-TABLE"]);
  assert.ok(!blocked.json.analysis.findings.some((f) => f.never));
  const sent = await cli(["run", ...flags], rest, PROFILES.unprotected, { approve: true });
  assert.equal(sent.exit, 0, sent.stdout);
  assert.ok(sent.instance.calls.length > 0);
});

test("check without a profile shows the refusal and the list's version (B-946)", async () => {
  const { exit, json } = await runCli(["check", "-"], { env: testEnv(), stdin: GRANT });
  assert.deepEqual([exit, json.decision, json.analysis.neverList], [3, "block", { version: 10 }]);
  assert.equal(json.analysis.findings.find((f) => f.rule === "NEVER-GRANT")?.never, true);
});
