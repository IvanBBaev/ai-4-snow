// B-946: impersonation and decryption at the CLI, refused as never-grants.test.js says, and what the four rows leave as it was.
import { test } from "node:test";
import assert from "node:assert/strict";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { PROFILES, allowFlags, cli, othersOf, refusedEverywhere } from "../support/never-cli.mjs";

refusedEverywhere({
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
    const allow = allowFlags(script);
    assert.equal(allow.length > 0, rules.length > 0, what);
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
