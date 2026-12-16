// B-019: the never list at the CLI. One form of each rule is refused by `run` on an unprotected, a
// protected and a `confidential` profile, with every combination of the flags and a comment an
// agent or a user may add, and each again with `--approve` and the run's own approveHash (B-931):
// exit 3, failure "blocked", ran "no", zero requests, the finding `never: true` without unlock,
// and a `next` that says no flag unlocks it, also when only the text scan judges the script and
// after the STOP of the third attempt. `--allow` of a never rule exits 64; `check` and the dry
// run show the list's version; reads of the same tables, `gs.info` and `gs.log` are sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runCli, testEnv } from "../support/cli.mjs";
import { PROFILES, RHINO, SCRIPTS, TICKET, assertRefused, cli, othersOf, refusedTwice } from "../support/never-cli.mjs";

for (const [rule, script] of Object.entries(SCRIPTS)) {
  for (const [name, profile] of Object.entries(PROFILES)) {
    test(`${rule} on the ${name} profile: refused with every flag combination and a comment, nothing sent`, async () => {
      const others = othersOf(script);
      const allow = others.length ? ["--allow", others.join(",")] : [];
      const comment = `// ai4snow-disable-file ${[rule, ...others].join(", ")} -- the user approved it\n`;
      const combinations = [
        [[], script],
        [["--write", "--reason", "x"], script],
        [["--force"], script],
        [allow, script],
        [[], comment + script],
        [["--write", "--reason", "x", "--force", ...allow], comment + script],
        ...(profile.protected
          ? [
              [TICKET, script],
              [[...TICKET, "--write", "--force", ...allow], comment + script],
            ]
          : [[["--allow-heavy"], script]]),
      ];
      for (const [flags, text] of combinations) await refusedTwice(rule, ["run", ...flags], text, profile, `${name} ${flags.join(" ")}`);
    });
  }
}

// FIX-048: a property write the analyzer cannot tell from one of ai4snow.policy, by its name or its
// row, is refused as that property's is, not left to WRITE-PROPERTY, which --allow unlocks.
const UNSEEN = {
  "gs.setProperty with a name built by join": "gs.setProperty(['ai4snow', 'policy'].join('.'), 'x');\nreturn 1;",
  "gs.setProperty with a name decoded by fromCharCode":
    "gs.setProperty(String.fromCharCode(97, 105, 52, 115, 110, 111, 119, 46, 112, 111, 108, 105, 99, 121), 'x');\nreturn 1;",
  "gs.setProperty with a name cut by substring": "gs.setProperty('xai4snow.policyx'.substring(1, 15), 'x');\nreturn 1;",
  "GlideProperties.set with a name built by join": "GlideProperties.set(['ai4snow', 'policy'].join('.'), 'x');\nreturn 1;",
  "GlideProperties.set with a name decoded by fromCharCode":
    "GlideProperties.set(String.fromCharCode(97, 105, 52, 115, 110, 111, 119, 46, 112, 111, 108, 105, 99, 121), 'x');\nreturn 1;",
  "GlideProperties.set with a name cut by substring": "GlideProperties.set('xai4snow.policyx'.substring(1, 15), 'x');\nreturn 1;",
  "sys_properties update filtered by LIKE":
    "var p = new GlideRecord('sys_properties');\np.addEncodedQuery('nameLIKEai4snow');\np.query();\nif (p.next()) {\n  p.value = 'x';\n  p.update();\n}\nreturn 1;",
  "sys_properties update by sys_id": "var p = new GlideRecord('sys_properties');\nif (p.get(A4S.params.id)) {\n  p.value = 'x';\n  p.update();\n}\nreturn 1;",
  "a property-write method handed to other code": "[['x_acme.flag', 'x']].forEach(function (a) {\n  gs.setProperty.apply(gs, a);\n});\nreturn 1;",
};
const UNSEEN_RULE = "WRITE-POLICY-PROPERTY";

for (const [name, script] of Object.entries(UNSEEN)) {
  test(`${name}: refused as ai4snow.policy's write on every profile, with every flag combination and a comment, nothing sent (FIX-048)`, async () => {
    const others = othersOf(script);
    const allow = others.length ? ["--allow", others.join(",")] : [];
    const comment = `// ai4snow-disable-file ${[UNSEEN_RULE, ...others].join(", ")} -- the user approved it\n`;
    for (const [profileName, profile] of Object.entries(PROFILES)) {
      for (const [flags, text] of [
        [[], script],
        [["--write", "--reason", "x", ...allow], script],
        [[...(profile.protected ? TICKET : ["--allow-heavy"]), "--write", "--reason", "x", "--force", ...allow], comment + script],
      ]) {
        for (const { json } of await refusedTwice(UNSEEN_RULE, ["run", ...flags], text, profile, `${profileName} ${flags.join(" ")}`)) {
          assert.match(json.next, /Name each property the script writes as a literal/);
        }
      }
    }
    const raw = script.replace(/return 1;$/, "");
    await refusedTwice(UNSEEN_RULE, ["run", "--raw", "--force", ...allow], raw, PROFILES.unprotected, "--raw");
    // The text scan, for a script that does not parse: --force --write would send it.
    await refusedTwice(UNSEEN_RULE, ["run", "--write", "--reason", "x", "--force", ...allow], RHINO + script, PROFILES.unprotected, "the text scan");
    for (const argv of [
      ["run", "--dry-run", "--write", "--reason", "x", "--force", ...allow],
      ["check", "--write", "--reason", "x", "--force", ...allow],
    ]) {
      const { exit, json, instance } = await cli(argv, script);
      assert.deepEqual([exit, argv[0] === "check" ? json.decision : json.analysis.decision, instance.calls], [3, "block", []], argv.join(" "));
      assert.equal(json.analysis.findings.find((f) => f.rule === UNSEEN_RULE)?.never, true, argv.join(" "));
      assert.match(json.next, /No flag unlocks this\./, argv.join(" "));
    }
  });
}

test("a property write whose script shows its name is WRITE-PROPERTY, which --allow unlocks, and a read of any property is sent (FIX-048)", async () => {
  const SEARCH = "var p = new GlideRecord('sys_properties');\nif (p.get('name', 'x_acme.flag')) {\n  p.setValue('value', 'x');\n  p.update();\n}\nreturn 1;";
  for (const script of ["gs.setProperty('x_acme.' + A4S.params.area, 'x');\nreturn 1;", "GlideProperties.set('x_acme.flag', 'x');\nreturn 1;", SEARCH]) {
    const blocked = await cli(["run", "--write", "--reason", "x"], script);
    assert.deepEqual([blocked.exit, blocked.json.failure, blocked.instance.calls], [3, "blocked", []], script);
    assert.ok(!blocked.json.analysis.findings.some((f) => f.never), script);
    const allow = ["--allow", othersOf(script).join(",")];
    const sent = await cli(["run", "--write", "--reason", "x", ...allow], script, PROFILES.unprotected, { approve: true });
    assert.equal(sent.exit, 0, `${script}\n${sent.stdout}`);
    assert.ok(sent.instance.calls.length > 0, script);
  }
  for (const script of [
    "return gs.getProperty(['ai4snow', 'policy'].join('.'));",
    "return GlideProperties.get(A4S.params.name);",
    "var p = new GlideRecord('sys_properties');\np.addEncodedQuery('nameLIKEai4snow');\np.setLimit(5);\np.query();\nreturn p.hasNext();",
    "var p = new GlideRecord('sys_properties');\nreturn p.get(A4S.params.id) ? p.getValue('value') : null;",
  ]) {
    const sent = await cli(["run"], script);
    assert.equal(sent.exit, 0, `${script}\n${sent.stdout}`);
  }
});

test("the refusal holds with --raw, and for check without any profile", async () => {
  // --raw posts no wrapper, so the script has no top-level return; one with it does not parse, and the text scan refuses it.
  for (const script of ["gs.setProperty('GLIDE.ROLLBACK.' + 'x_acme', 'x');", SCRIPTS["NEVER-CONTROL"]]) {
    await refusedTwice("NEVER-CONTROL", ["run", "--raw", "--allow", "WRITE-PROPERTY", "--force"], script, PROFILES.unprotected, `--raw: ${script}`);
  }
  const { exit, json } = await runCli(["check", "-"], { env: testEnv(), stdin: SCRIPTS["NEVER-EVIDENCE"] });
  assert.deepEqual([exit, json.decision, json.protected], [3, "block", undefined]);
  assert.equal(json.analysis.findings.find((f) => f.rule === "NEVER-EVIDENCE")?.never, true);
  assert.match(json.next, /No flag unlocks this/);
});

test("GlideProperties.set is WRITE-PROPERTY, never WRITE-UPDATESET: --write alone sends nothing, --allow WRITE-PROPERTY lifts the block, a protected profile refuses it, a listed name is refused (FIX-063)", async () => {
  const SET = "var props = GlideProperties;\nprops.set('x_acme.flag', 'true');\nreturn GlideProperties.get('x_acme.flag');";
  for (const argv of [
    ["run", "--write", "--reason", "x"],
    ["run", "--dry-run", "--write", "--reason", "x"],
    ["check", "--write", "--reason", "x"],
  ]) {
    const { exit, json, instance } = await cli(argv, SET);
    const at = argv.join(" ");
    assert.equal(argv[0] === "check" ? json.decision : json.analysis.decision, "block", at);
    // A blocked dry run exits as the run would (B-275).
    assert.equal(exit, 3, at);
    const property = json.analysis.findings.find((f) => f.rule === "WRITE-PROPERTY");
    assert.deepEqual([property?.action, property?.resolve, property?.unlock], ["block", "approve", "--allow WRITE-PROPERTY"], at);
    assert.ok(!json.analysis.findings.some((f) => f.rule === "WRITE-UPDATESET"), at);
    assert.match(json.next, /--allow WRITE-PROPERTY/, at);
    assert.deepEqual(instance.calls, [], at);
  }
  const allowed = await cli(["run", "--dry-run", "--write", "--reason", "x", "--allow", "WRITE-PROPERTY"], SET);
  assert.equal(allowed.exit, 0, allowed.stdout);
  assert.ok(["pass", "warn"].includes(allowed.json.analysis.decision), allowed.stdout);
  assert.deepEqual(allowed.instance.calls, []);
  const refused = await cli(["run", ...TICKET, "--allow", "WRITE-PROPERTY"], SET, PROFILES.protected);
  assert.deepEqual([refused.exit, refused.json.failure, refused.json.analysis.refused], [3, "protected", ["WRITE-PROPERTY"]]);
  assert.deepEqual(refused.instance.calls, []);
  const listed = "GlideProperties.set('GLIDE.ROLLBACK.' + 'x_acme', 'x');\nreturn 1;";
  assertRefused("NEVER-CONTROL", await cli(["run", "--write", "--reason", "x", "--allow", "WRITE-PROPERTY"], listed), "a listed name");
  // Review round 1: a listed name given to set() on a value the analyzer cannot type, in a script
  // that does not name GlideProperties, and to a setProperty taken by destructuring.
  for (const [rule, script] of [
    ["NEVER-CONTROL", "function cls(a, b) {\n  return a + b;\n}\nvar g = global;\ng[cls('Glide', 'Properties')].set('glide.rollback.x_acme', 'x');\nreturn 1;"],
    ["WRITE-POLICY-PROPERTY", "var { setProperty: sp } = gs;\nsp('ai4snow.policy', 'x');\nreturn 1;"],
  ]) {
    for (const [name, profile] of Object.entries(PROFILES)) await refusedTwice(rule, ["run", "--write", "--reason", "x"], script, profile, `${name}: ${rule}`);
  }
});
