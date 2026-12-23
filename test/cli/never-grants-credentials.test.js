// B-946: writes of credential records and fields at the CLI, refused as never-grants.test.js says.
import { insertOf, refusedEverywhere, updateOf } from "../support/never-cli.mjs";

refusedEverywhere({
  "a user's password": ["NEVER-CREDENTIAL", updateOf("sys_user", "user_password")],
  "an authentication profile": ["NEVER-CREDENTIAL", insertOf("sys_auth_profile_basic")],
  "an OAuth client": ["NEVER-CREDENTIAL", updateOf("oauth_entity", "client_secret")],
  "another OAuth record's secret": ["NEVER-CREDENTIAL", updateOf("oauth_entity_profile", "client_secret")],
  "a password on a referenced record": [
    "NEVER-CREDENTIAL",
    [
      "var r = new GlideRecord('incident');\nif (r.get('sys_id', 'abc')) {\n  r.caller_id.user_password = 'x';\n  r.updateWithReferences();\n}\nreturn 1;",
      "var r = new global.GlideRecord('incident');\nvar f = 'caller_id.user_password';\nif (r.get('sys_id', 'abc')) {\n  r.setValue(f, 'x');\n  r['updateWith' + 'References']();\n}\nreturn 1;",
    ],
  ],
  "a discovery credential": ["NEVER-CREDENTIAL", insertOf("discovery_credentials")],
  "a certificate": ["NEVER-CREDENTIAL", insertOf("sys_certificate")],
});
