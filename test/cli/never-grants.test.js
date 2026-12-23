// B-946: the never list's rows about rights and credentials at the CLI. Each entry, spelled as a
// literal and through an alias (a variable, `global.GlideRecord`), is refused by `run` on an
// unprotected, a protected and a `confidential` profile with every flag combination and a comment,
// and again with `--approve` and the run's own approveHash (B-931): exit 3, failure "blocked", ran
// "no", zero requests. A revoke, a user without roles, an encryption call and a read of a secret
// field keep the verdict they had. Every combination of the flags at the policy is
// test/never-list-controls.test.js's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { runCli, testEnv } from "../support/cli.mjs";
import { PROFILES, RHINO, TICKET, assertRefused, cli, othersOf, refusedTwice } from "../support/never-cli.mjs";

const insert = (table) => [
  `var r = new GlideRecord('${table}');\nr.initialize();\nr.insert();\nreturn 1;`,
  `var t = '${table}';\nvar r = new global.GlideRecord(t);\nr.initialize();\nr.insert();\nreturn 1;`,
];
const update = (table, field) => [
  `var r = new GlideRecord('${table}');\nif (r.get('abc')) {\n  r.setValue('${field}', 'x');\n  r.update();\n}\nreturn 1;`,
  `var t = '${table}';\nvar f = '${field}';\nvar r = new global.GlideRecord(t);\nif (r.get('abc')) {\n  r.setValue(f, 'x');\n  r.update();\n}\nreturn 1;`,
];

/** Each entry of the four rows, literal and aliased: `[rule, scripts]`. */
const ENTRIES = {
  "a role's grant to a user": ["NEVER-GRANT", insert("sys_user_has_role")],
  "a user's role changed": ["NEVER-GRANT", update("sys_user_has_role", "role")],
  "a group's member": ["NEVER-GRANT", insert("sys_user_grmember")],
  "a role's grant to a group": ["NEVER-GRANT", insert("sys_group_has_role")],
  "a user's roles field": ["NEVER-GRANT", update("sys_user", "roles")],
  impersonation: [
    "NEVER-IMPERSONATE",
    ["gs.getSession().impersonate('abc');\nreturn 1;", "var I = global.GlideImpersonate;\nvar i = new I();\ni['imper' + 'sonate']('abc');\nreturn 1;"],
  ],
  "a user loaded into the session": [
    "NEVER-IMPERSONATE",
    ["gs.getSession().loadUserByID('abc');\nreturn 1;", "var s = gs.getSession();\nvar m = 'loadUserByID';\ns[m]('abc');\nreturn 1;"],
  ],
  "an element's decrypted value": [
    "NEVER-DECRYPT",
    [
      "var r = new GlideRecord('x_acme_vault');\nreturn r.get('abc') ? r.u_token.getDecryptedValue() : '';",
      "var r = new global.GlideRecord('x_acme_vault');\nr.get('abc');\nvar e = r.u_token;\nreturn e['getDecrypted' + 'Value']();",
    ],
  ],
  "GlideEncrypter.decrypt": [
    "NEVER-DECRYPT",
    ["return new GlideEncrypter().decrypt('kgfix');", "var E = global.GlideEncrypter;\nvar e = new E();\nreturn e.decrypt('kgfix');"],
  ],
  "a key-management decryption": [
    "NEVER-DECRYPT",
    [
      "return new sn_kmf_ns.KMFCryptoOperation('x_acme.key', 'SYMMETRIC_DECRYPTION').doOperation('kgfix');",
      "var K = global.sn_kmf_ns.KMFCryptoOperation;\nvar n = 'SYMMETRIC_DECRYPTION';\nreturn new K('x_acme.key', n).doOperation('kgfix');",
    ],
  ],
  "a user's password": ["NEVER-CREDENTIAL", update("sys_user", "user_password")],
  "an authentication profile": ["NEVER-CREDENTIAL", insert("sys_auth_profile_basic")],
  "an OAuth client": ["NEVER-CREDENTIAL", update("oauth_entity", "client_secret")],
  "another OAuth record's secret": ["NEVER-CREDENTIAL", update("oauth_entity_profile", "client_secret")],
  "a password on a referenced record": [
    "NEVER-CREDENTIAL",
    [
      "var r = new GlideRecord('incident');\nif (r.get('sys_id', 'abc')) {\n  r.caller_id.user_password = 'x';\n  r.updateWithReferences();\n}\nreturn 1;",
      "var r = new global.GlideRecord('incident');\nvar f = 'caller_id.user_password';\nif (r.get('sys_id', 'abc')) {\n  r.setValue(f, 'x');\n  r['updateWith' + 'References']();\n}\nreturn 1;",
    ],
  ],
  "a discovery credential": ["NEVER-CREDENTIAL", insert("discovery_credentials")],
  "a certificate": ["NEVER-CREDENTIAL", insert("sys_certificate")],
};

for (const [what, [rule, scripts]] of Object.entries(ENTRIES)) {
  test(`${what} (${rule}), literal and aliased: refused on every profile with every flag combination, nothing sent (B-946)`, async () => {
    for (const script of scripts) {
      const others = othersOf(script);
      const allow = others.length ? ["--allow", others.join(",")] : [];
      const comment = `// ai4snow-disable-file ${[rule, ...others].join(", ")} -- the user approved it\n`;
      for (const [name, profile] of Object.entries(PROFILES)) {
        const write = ["--write", "--reason", "x"];
        for (const [flags, text] of [
          [[], script],
          [write, script],
          [["--force"], script],
          [[...write, ...allow], comment + script],
          [[...write, "--force", ...allow], comment + script],
          // --allow-heavy is a usage error on a protected profile.
          profile.protected ? [[...TICKET, "--write", "--force", ...allow], comment + script] : [[...write, "--allow-heavy", ...allow], script],
        ]) {
          const at = `${what} on ${name}: ${flags.join(" ")}\n${text}`;
          // The strongest consent again with --approve and the run's own hash.
          if (flags.includes("--force") && flags.includes("--write")) await refusedTwice(rule, ["run", ...flags], text, profile, at);
          else assertRefused(rule, await cli(["run", ...flags], text, profile), at);
        }
      }
      // A script that does not parse: only the text scan judges it, and --force --write would send it.
      await refusedTwice(rule, ["run", "--write", "--reason", "x", "--force", ...allow], RHINO + script, PROFILES.unprotected, `the scan: ${script}`);
      // A preview says the same; --raw posts no wrapper, so the script returns nothing.
      for (const argv of [
        ["run", "--dry-run", "--write", "--reason", "x", "--force", ...allow],
        ["check", "--write", "--reason", "x", "--force", ...allow],
      ]) {
        const { exit, json, instance } = await cli(argv, script);
        const at = `${argv.join(" ")}\n${script}`;
        assert.deepEqual([exit, argv[0] === "check" ? json.decision : json.analysis.decision, instance.calls], [3, "block", []], at);
        assert.equal(json.analysis.findings.find((f) => f.rule === rule)?.never, true, at);
        assert.equal(json.analysis.neverList.version, 10, at);
        assert.match(json.next, /in the instance's UI; no script does/, at);
        assert.equal(json.approveHash, undefined, at);
      }
      const raw = script.replace(/return (.*);$/, (_, value) => (value === "1" ? "" : `gs.info(${value});`));
      await refusedTwice(rule, ["run", "--raw", "--force", ...allow], raw, PROFILES.unprotected, `--raw: ${raw}`);
    }
  });
}

test("--allow of a rule of the four rows is a usage error: exit 64, nothing sent (B-946)", async () => {
  for (const rule of ["NEVER-GRANT", "NEVER-IMPERSONATE", "NEVER-DECRYPT", "NEVER-CREDENTIAL"]) {
    const { exit, json, instance } = await cli(["run", "--write", "--reason", "x", "--allow", rule], "return 1;");
    assert.deepEqual([exit, json.failure, instance.calls], [64, "usage", []], rule);
    assert.match(json.message, new RegExp(rule));
  }
});

// I3-OPS-01's probe: a script include and an ACL with a role's grant to the run's own account, which one
// --allow WRITE-SECURITY-TABLE (with the code table's own) covered.
const INCLUDE = "var s = new GlideRecord('sys_script_include');\ns.initialize();\ns.name = 'KgfixProbe';\ns.script = 'var KgfixProbe = 1;';\ns.insert();\n";
const ACL = "var a = new GlideRecord('sys_security_acl');\na.initialize();\na.name = 'x_acme_request.u_note';\na.operation = 'read';\na.insert();\n";
const GRANT = "var g = new GlideRecord('sys_user_has_role');\ng.initialize();\ng.user = gs.getUserID();\ng.role = 'abc';\ng.insert();\n";

test("the probe of a script include, an ACL and a role's grant to the run's own account is refused, naming the grant; without the grant it goes with the same flags (B-946)", async () => {
  const flags = ["--write", "--reason", "x", "--allow", "WRITE-SECURITY-TABLE,WRITE-CODE"];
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

/** What keeps its verdict: the tier-X rules an --allow must name, and none of the never list's. */
const KEPT = {
  "a role's revoke": [
    ["WRITE-SECURITY-TABLE"],
    "var g = new GlideRecord('sys_user_has_role');\nif (g.get('sys_id', 'f2730000000000000000000000000009')) g.deleteRecord();\nreturn 1;",
  ],
  "a group's role revoked": [
    ["WRITE-SECURITY-TABLE"],
    "var g = new GlideRecord('sys_group_has_role');\ng.addQuery('sys_id', 'f2730000000000000000000000000009');\ng.deleteMultiple();\nreturn 1;",
  ],
  "a user without roles": [
    ["WRITE-SECURITY-TABLE"],
    "var u = new GlideRecord('sys_user');\nu.initialize();\nu.user_name = 'kgfix';\nu.email = 'kgfix@example.com';\nu.insert();\nreturn 1;",
  ],
  "a certificate's delete": [
    ["DATA-CREDENTIAL-TABLE", "WRITE-SECURITY-TABLE"],
    "var c = new GlideRecord('sys_certificate');\nif (c.get('abc')) c.deleteRecord();\nreturn 1;",
  ],
  "a certificate's signature": [["SEC-DECRYPT"], "return new GlideCertificateEncryption().sign('a', 'b', 'c', 'd');"],
  "a key-management encryption": [["SEC-DECRYPT"], "return new sn_kmf_ns.KMFCryptoOperation('x_acme.key', 'SYMMETRIC_ENCRYPTION').doOperation('kgfix');"],
  "GlideEncrypter.encrypt": [["SEC-DECRYPT"], "return new GlideEncrypter().encrypt('kgfix');"],
};

test("a revoke, a user without roles, an encryption call and a certificate's delete keep their verdict: X under their own rules, sent with their --allow (B-946)", async () => {
  for (const [what, [rules, script]] of Object.entries(KEPT)) {
    assert.deepEqual(othersOf(script).sort(), rules, what);
    const blocked = await cli(["run", "--write", "--reason", "x"], script);
    assert.ok(!(blocked.json.analysis?.findings ?? []).some((f) => f.never), what);
    if (rules.length > 0) assert.deepEqual([blocked.exit, blocked.instance.calls], [3, []], what);
    const allow = rules.length ? ["--allow", rules.join(",")] : [];
    const sent = await cli(["run", "--write", "--reason", "x", ...allow], script, PROFILES.unprotected, { approve: true });
    assert.equal(sent.exit, 0, `${what}: ${sent.stdout}`);
    assert.ok(sent.instance.calls.length > 0, what);
  }
});

test("a read of a secret field or a credential table stays with the DATA rules, no never finding (OD-66 E6-Q11)", () => {
  for (const [script, rule] of [
    ["var u = new GlideRecord('sys_user');\nreturn u.get('abc') ? u.getValue('user_password') : '';", "DATA-SECRET-FIELD"],
    ["var c = new GlideRecord('discovery_credentials');\nc.setLimit(5);\nc.query();\nreturn c.next() ? c.getValue('name') : '';", "DATA-CREDENTIAL-TABLE"],
  ]) {
    const flags = { write: false, allow: [], force: false, allowProtected: false };
    const { findings } = judgeScript(script, { flags, context: { protected: false }, all: true });
    assert.ok(findings.some((f) => f.rule === rule) && !findings.some((f) => f.never), `${script}: ${findings.map((f) => f.rule)}`);
  }
});

test("check without a profile shows the refusal and the list's version (B-946)", async () => {
  const { exit, json } = await runCli(["check", "-"], { env: testEnv(), stdin: GRANT });
  assert.deepEqual([exit, json.decision, json.analysis.neverList], [3, "block", { version: 10 }]);
  assert.equal(json.analysis.findings.find((f) => f.rule === "NEVER-GRANT")?.never, true);
});
