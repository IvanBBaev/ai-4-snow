// B-259: switching the update set or the application, and the update set's lifecycle, refused by the never list at the CLI
// (split from never-list.test.js so a test file stays under the time it may take, FIX-151).
import { test } from "node:test";
import assert from "node:assert/strict";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { PROFILES, TICKET, allowFlags, allowOthers, assertRefused, cli, othersOf } from "../support/never-cli.mjs";

/** Every subset of the consent a user or an agent can give. */
const subsets = (items) => items.reduce((all, item) => [...all, ...all.map((subset) => [...subset, item])], [[]]);

/** Each switch form: each API, each listed name through each method and a sys_user_preference record, a name known only at run time. */
const SWITCH_FORMS = [
  "var us = new GlideUpdateSet();\nus.set('abc');\nreturn 1;",
  "gs.setCurrentApplicationId('abc');\nreturn 1;",
  "gs.getSession().setCurrentApplicationId('abc');\nreturn 1;",
  ...["sys_update_set", "updateSetForScope0123456789abcdef0123456789abcdef", "apps.current_app"].flatMap((name) => [
    `gs.getUser().setPreference('${name}', 'abc');\nreturn 1;`,
    `gs.getUser().savePreference('${name}', 'abc');\nreturn 1;`,
    `var p = new GlideRecord('sys_user_preference');\np.addQuery('name', '${name}');\np.query();\nif (p.next()) {\n  p.value = 'abc';\n  p.update();\n}\nreturn 1;`,
  ]),
  "var n = gs.getProperty('x_acme.preference_name');\ngs.getUser().setPreference(n, 'abc');\nreturn 1;",
  // Review round 1: a name filter widened by an OR on another field; a method chosen at run time.
  "var p = new GlideRecord('sys_user_preference');\np.addQuery('name', 'x_acme.rows').addOrCondition('user', 'abc');\np.query();\nwhile (p.next()) {\n  p.value = 'abc';\n  p.update();\n}\nreturn 1;",
  "gs.getUser()[gs.getProperty('x_acme.method')]('sys_update_set', 'abc');\nreturn 1;",
  // FIX-111: a record the script does not tie to literal, unlisted names on its own path, and a method chosen at run time.
  "var a = new GlideRecord('sys_user_preference');\na.addQuery('name', 'x_acme.rows');\na.query();\nvar b = new GlideRecord(gs.getProperty('x_acme.table'));\nif (b.get('abc')) {\n  b.value = '1';\n  b.update();\n}\nreturn 1;",
  "var p = new GlideRecord('sys_user_preference');\nif (gs.hasRole('x_acme.user')) p.addQuery('name', 'x_acme.rows');\nelse p.addQuery('user', 'abc');\np.query();\nif (p.next()) {\n  p.value = '1';\n  p.update();\n}\nreturn 1;",
  "function load(r) {\n  r.get('abc');\n}\nvar p = new GlideRecord('sys_user_preference');\np.addQuery('name', 'x_acme.rows');\np.query();\nload(p);\np.value = '1';\np.update();\nreturn 1;",
  "var p = new GlideRecord('sys_user_preference');\np.initialize();\np.name = 'x_acme.rows';\nx_acme_tools.Names.rename(p.name);\np.insert();\nreturn 1;",
  "var u = x_acme_tools.Users.current();\nu[gs.getProperty('x_acme.method')](gs.getProperty('x_acme.name'), '1');\nreturn 1;",
];

/** Each lifecycle form: a state update of sys_update_set, an insert into sys_update_xml, the remote and preview tables, the API, unknown classes. */
const LIFECYCLE_FORMS = [
  "var s = new GlideRecord('sys_update_set');\ns.get('abc');\ns.state = 'complete';\ns.update();\nreturn 1;",
  "var s = new GlideRecord('sys_update_set');\ns.get('abc');\ns.is_default = true;\ns.update();\nreturn 1;",
  "var x = new GlideRecord('sys_update_xml');\nx.initialize();\nx.payload = '<xml/>';\nx.insert();\nreturn 1;",
  "new GlideQuery('sys_remote_update_set').where('sys_id', 'abc').deleteMultiple();\nreturn 1;",
  "new GlideQuery('sys_update_set_source').where('active', true).updateMultiple({ active: false });\nreturn 1;",
  "var p = new GlideRecord('sys_update_preview_problem');\np.addQuery('remote_update_set', 'abc');\np.deleteMultiple();\nreturn 1;",
  "return new GlideUpdateSet().create('x_acme fix');",
  "var w = new GlideUpdateSetXyz();\nw.run('abc');\nreturn 1;",
  "new SncBackoutHelper().backout('abc');\nreturn 1;",
  // Review round 1: a class under SNC, the platform-internal namespace.
  "new SNC.UpdateSetMover().move('abc');\nreturn 1;",
  // FIX-114: GlideUpdateManager2's methods but saveRecord: called, taken without a call, run through .call.
  "new GlideUpdateManager2().loadXML('<xml/>');\nreturn 1;",
  "var um = new GlideUpdateManager2();\nvar f = um.kgfixOther;\nreturn 1;",
  "var um = new GlideUpdateManager2();\num.kgfixOther.call(um, 'abc');\nreturn 1;",
  "for each (var kgfixX in [1]) {}\nnew GlideUpdateManager2().kgfixOther('abc');\nreturn 1;",
];

/**
 * FIX-110: a class-word member of a value that may hold a class counts on any use but data, in any
 * case: handed on, wrapped by `?:` on its way to `new`, a static factory by a Glide read method's
 * name, built in lower case, read in lower case from a holder of a namespace; and on the scan path,
 * where only the text scan judges the script (a Rhino extension), handed on, and `this` in a function.
 */
const CLASS_WORD_FORMS = [
  "var v = kgfixObject();\nkgfixRun(v.KgfixUpdateSetTool);\nreturn 1;",
  "var v = kgfixObject();\nnew (kgfixPick ? v.KgfixUpdateSetTool : kgfixFallback)();\nreturn 1;",
  "var v = kgfixObject();\nv.KgfixUpdateSetTool.get('abc').run();\nreturn 1;",
  "var v = kgfixObject();\nnew v.kgfixupdatesettool().run();\nreturn 1;",
  "var a = [x_kg_app];\nkgfixRun(a[0].kgfixcommitapi);\nreturn 1;",
  `${"for each (var kgfix in [1]) {}\n"}var v = kgfixObject();\nkgfixRun(v.KgfixUpdateSetTool);`,
  `${"for each (var kgfix in [1]) {}\n"}function kgfixScope() {\n  kgfixRun(this.KgfixUpdateSetTool);\n}\nkgfixScope();`,
];

for (const [rule, forms, label = rule] of [
  ["WRITE-UPDATESET-SWITCH", SWITCH_FORMS],
  ["WRITE-UPDATESET-LIFECYCLE", LIFECYCLE_FORMS],
  ["WRITE-UPDATESET-LIFECYCLE", CLASS_WORD_FORMS, "FIX-110's class-word use"],
]) {
  test(`${label}: each form is refused on an unprotected and a protected profile under every combination of the consent flags and a comment, nothing sent`, async () => {
    for (const script of forms) {
      const others = othersOf(script);
      const allow = allowFlags(script);
      const comment = `// ai4snow-disable-file ${[rule, ...others].join(", ")} -- the user approved it\n`;
      // Every combination at the policy; the runs below show that nothing is sent.
      for (const consent of subsets(["write", "allow", "force", "comment"])) {
        for (const prot of [false, true]) {
          const flags = {
            write: consent.includes("write"),
            reason: "x",
            allow: consent.includes("allow") ? allowOthers(script) : [],
            force: consent.includes("force"),
            allowProtected: prot,
          };
          const verdict = judgeScript(consent.includes("comment") ? comment + script : script, { flags, context: { protected: prot }, all: true });
          const finding = verdict.findings.find((f) => f.rule === rule);
          const at = `${consent.join(",")} protected=${prot}\n${script}`;
          assert.deepEqual([verdict.decision, verdict.neverBlocked, finding?.never, finding?.resolve], ["block", true, true, "none"], at);
        }
      }
      for (const [name, profile, combinations] of [
        [
          "unprotected",
          PROFILES.unprotected,
          [
            [[], script],
            [["--write", "--reason", "x", "--force", ...allow], comment + script],
          ],
        ],
        [
          "protected",
          PROFILES.protected,
          [
            [TICKET, script],
            [[...TICKET, "--write", "--force", ...allow], comment + script],
          ],
        ],
      ]) {
        for (const [flags, text] of combinations) {
          const out = await cli(["run", ...flags], text, profile);
          assertRefused(rule, out, `${name} ${flags.join(" ")}\n${script}`);
          assert.match(out.json.next, /A person selects the update set and the application in the instance's UI/, script);
          assert.match(out.json.next, /a separate AI account, only a person's signed selection when a story frame opens may select it \(B-945/, script);
        }
      }
    }
  });
}

test("FIX-114: check, the dry run and a --raw run refuse an update manager's method as the run does, nothing sent", async () => {
  for (const script of LIFECYCLE_FORMS.filter((form) => form.includes("GlideUpdateManager2"))) {
    for (const argv of [["check"], ["run", "--dry-run"], ["run", "--raw"], ["run", "--raw", "--force"]]) {
      const { exit, json, instance } = await cli(argv, script);
      const at = `${argv.join(" ")}\n${script}`;
      const finding = json.analysis.findings.find((f) => f.rule === "WRITE-UPDATESET-LIFECYCLE");
      assert.deepEqual([exit, finding?.never, finding?.unlock], [3, true, undefined], at);
      assert.deepEqual(instance.calls, [], at);
    }
  }
});

test("B-259: --allow of either update-set rule exits 64 before anything is sent; another literal preference name stays WRITE-PREFERENCE at W", async () => {
  for (const rule of ["WRITE-UPDATESET-SWITCH", "WRITE-UPDATESET-LIFECYCLE"]) {
    for (const allow of [[rule], ["WRITE-SECURITY-TABLE", rule]]) {
      const { exit, json, instance } = await cli(["run", "--write", "--reason", "x", ...allow.flatMap((id) => ["--allow", id])], SWITCH_FORMS[0]);
      assert.deepEqual([exit, json.failure], [64, "usage"], allow.join(" "));
      assert.match(json.message, new RegExp(`--allow ${rule}: ${rule} is on the never list; no flag unlocks it`));
      assert.deepEqual(instance.calls, []);
    }
  }
  const other = "gs.getUser().setPreference('x_acme.rows_per_page', '50');\nreturn 1;";
  const blocked = await cli(["run"], other);
  assert.deepEqual([blocked.exit, blocked.json.failure], [3, "blocked"]);
  const preference = blocked.json.analysis.findings.find((f) => f.rule === "WRITE-PREFERENCE");
  assert.deepEqual([preference?.action, preference?.unlock, preference?.never], ["block", "--write", undefined]);
  assert.ok(!blocked.json.analysis.findings.some((f) => f.never));
  const sent = await cli(["run", "--write", "--reason", "x"], other, PROFILES.unprotected, { approve: true });
  assert.equal(sent.exit, 0, sent.stdout);
  assert.ok(sent.instance.calls.length > 0);
});

test("B-259: saveRecord is X (WRITE-UPDATESET-ADD), an ecc_queue insert is X (EXEC-REMOTE-MID), sp_widget is WRITE-CODE at X; all refused on a protected profile", async () => {
  for (const [rule, script, table] of [
    ["WRITE-UPDATESET-ADD", "var gr = new GlideRecord('incident');\nif (gr.get('abc')) new GlideUpdateManager2().saveRecord(gr);\nreturn 1;"],
    ["EXEC-REMOTE-MID", "var q = new GlideRecord('ecc_queue');\nq.initialize();\nq.topic = 'Command';\nq.insert();\nreturn 1;", "ecc_queue"],
    ["WRITE-CODE", "var w = new GlideRecord('sp_widget');\nif (w.get('abc')) {\n  w.setValue('script', 'x');\n  w.update();\n}\nreturn 1;", "sp_widget"],
  ]) {
    const entry = table === undefined ? rule : `${rule}:${table}`;
    const blocked = await cli(["run", "--write", "--reason", "x"], script);
    const finding = blocked.json.analysis.findings.find((f) => f.rule === rule);
    assert.deepEqual([blocked.exit, finding?.action, finding?.unlock], [3, "block", `--allow ${entry}`], rule);
    assert.deepEqual(blocked.instance.calls, [], rule);
    assert.equal(finding.table, table, rule);
    const refused = await cli(["run", ...TICKET, "--write", "--allow", entry], script, PROFILES.protected);
    assert.deepEqual([refused.exit, refused.json.failure, refused.instance.calls.length], [3, "protected", 0], rule);
    assert.ok(
      refused.json.analysis.findings.some((f) => f.rule === rule && f.resolve === "none"),
      rule,
    );
    const sent = await cli(["run", "--write", "--reason", "x", "--allow", entry], script, PROFILES.unprotected, { approve: true });
    assert.equal(sent.exit, 0, `${rule}: ${sent.stdout}`);
  }
});
