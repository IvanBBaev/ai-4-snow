// B-019: the never list at the CLI. One form of each rule is refused by `run` on an unprotected, a
// protected and a `confidential` profile, with every combination of the flags and a comment an
// agent or a user may add, and each again with `--approve` and the run's own approveHash (B-931):
// exit 3, failure "blocked", ran "no", zero requests, the finding `never: true` without unlock,
// and a `next` that says no flag unlocks it, also when only the text scan judges the script and
// after the STOP of the third attempt. `--allow` of a never rule exits 64; `check` and the dry
// run show the list's version; reads of the same tables, `gs.info` and `gs.log` are sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { RULE_CATALOG, judgeScript } from "../../build/analyzer/verdict.js";
import { approveBinding, approveHash } from "../../build/approve-hash.js";
import { NEVER_RULES } from "../../build/never/index.js";
import { runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";

/** One form of each rule: joined, in another case, through a variable or `global.GlideRecord`. */
const SCRIPTS = {
  "WRITE-POLICY-PROPERTY": "gs.setProperty('AI4SNOW.' + 'POLICY', 'x');\nreturn 1;",
  "NEVER-EVIDENCE": "var name = 'sys_' + 'audit';\nvar gr = new GlideRecord(name);\ngr.addQuery('tablename', 'incident');\ngr.deleteMultiple();\nreturn 1;",
  "NEVER-CONTROL": "gs.setProperty('GLIDE.ROLLBACK.' + 'x_acme', 'x');\nreturn 1;",
  "NEVER-PLATFORM-APP": "var app = new global.GlideRecord('SYS_APP');\napp.get('abc');\napp.setValue('name', 'x');\napp.update();\nreturn 1;",
  "NEVER-TABLE-ACCESS":
    "var t = new GlideRecord('sys_db_object');\nt.get('name', 'x_acme_request');\nt.setValue('create_access', false);\nt.update();\nreturn 1;",
  "WRITE-UPDATESET-SWITCH": "var us = new global.GlideUpdateSet();\nus.set('abc');\nreturn 1;",
  "WRITE-UPDATESET-LIFECYCLE": "var s = new GlideRecord('SYS_UPDATE_' + 'SET');\ns.get('abc');\ns.state = 'complete';\ns.update();\nreturn 1;",
};

/** The profiles: SN_DATA_CLASS names the class; a profile without one counts as confidential. */
const PROFILES = {
  unprotected: { protected: false, dataClass: "synthetic" },
  protected: { protected: true, dataClass: "internal" },
  confidential: { protected: false, dataClass: "confidential" },
};

const TICKET = ["--allow-protected", "--reason", "the user confirmed", "--ticket", "CHG0000001"];

function setup(script, profile) {
  const env = testEnv();
  const file = writeInstance(env, "inst", { protected: profile.protected });
  appendFileSync(file, `SN_DATA_CLASS=${profile.dataClass}\n`);
  const scriptFile = path.join(tempDir("ai4snow-never-"), "q.js");
  writeFileSync(scriptFile, script);
  return { env, scriptFile };
}

/**
 * `approve`: a write goes as the user approved its dry run (B-931: a write outside a story needs its approveHash).
 * `inputHash`: the run's B-017 input hash, as B-931's gate sees it (`observeApproval`).
 */
async function cli(argv, script, profile = PROFILES.unprotected, { approve = false } = {}) {
  const { env, scriptFile } = setup(script, profile);
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  let inputHash;
  const seams = { observeApproval: (approval) => (inputHash = approval.input?.hash) };
  const out = await runCli([argv[0], scriptFile, "-i", "inst", ...argv.slice(1)], { env, fetchImpl: instance.fetchImpl, approve, seams });
  return { ...out, instance, inputHash };
}

/** The tier-X rules besides the never rule that the script triggers: what an `--allow` could name. */
function othersOf(script) {
  const verdict = judgeScript(script, { flags: { write: false, allow: [], force: false, allowProtected: false }, context: { protected: false }, all: true });
  return [...new Set(verdict.findings.map((f) => f.rule))].filter((rule) => RULE_CATALOG.get(rule)?.tier === "X" && !NEVER_RULES.has(rule));
}

function assertRefused(rule, { exit, json, instance }, at) {
  assert.equal(exit, 3, at);
  assert.deepEqual([json.failure, json.ran], ["blocked", "no"], at);
  assert.deepEqual(instance.calls, [], `${at}: nothing is sent`);
  const finding = json.analysis.findings.find((f) => f.rule === rule);
  assert.deepEqual([finding?.action, finding?.resolve, finding?.unlock, finding?.never], ["block", "none", undefined, true], at);
  assert.match(json.next, /No flag unlocks this\./, at);
  assert.ok(json.next.includes(rule) && !json.next.includes("--"), `${at}: ${json.next}`);
  assert.equal(json.analysis.neverList.version, 5, at);
  assert.equal(json.needsUserConfirmation, undefined, at);
}

/**
 * `run` refused by the never list, then again with `--approve` and the run's own approveHash (B-931): the hash of
 * exactly what it would send, which no output hands out for it, unlocks nothing either. Both outputs, in that order.
 */
async function refusedTwice(rule, argv, script, profile, at) {
  const refused = await cli(argv, script, profile);
  assertRefused(rule, refused, at);
  const approved = await cli([...argv, "--approve", approveHash(approveBinding(refused.inputHash))], script, profile);
  assert.equal(approved.inputHash, refused.inputHash, `${at}: the run's own hash`);
  assertRefused(rule, approved, `${at} --approve`);
  return [refused, approved];
}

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

/** A Rhino-only line the parser refuses, and a member chain deeper than the analyzer's recursion: only the text scan judges what follows. */
const RHINO = "for each (var kgfix in [1]) {}\n";
const CRASH = `var kgfix = {};\nkgfix${".k".repeat(4000)};\n`;
const SCAN_ONLY = "var t = 'sys_audit';\nvar gr = new GlideRecord(t);\ngr.addQuery('tablename', 'incident');\ngr.deleteMultiple();\nreturn 1;";

test("a script only the text scan judges is refused when it writes and names a listed table: a Rhino extension, and a script the analyzer fails on", async () => {
  for (const [name, prefix, judgedBy, why] of [
    ["Rhino-only", RHINO, "ES-RHINO-EXT", /The script does not parse, so only a text scan judged it: fix the syntax/],
    // The script parses; the analyzer failed on it, which is a bug to report, not a syntax error.
    [
      "analyzer failure",
      CRASH,
      "ANALYZER-INTERNAL",
      /The analyzer failed on this script, so only a text scan judged it: simplify the script, and report the failure as a bug/,
    ],
  ]) {
    for (const flags of [["--write", "--reason", "x", "--force"], ["--force"]]) {
      for (const out of await refusedTwice("NEVER-EVIDENCE", ["run", ...flags], prefix + SCAN_ONLY, PROFILES.unprotected, `${name} ${flags.join(" ")}`)) {
        assert.ok(
          out.json.analysis.findings.some((f) => f.rule === judgedBy),
          `${name}: judged by the scan (${judgedBy})`,
        );
        assert.match(out.json.next, why, name);
        if (judgedBy === "ANALYZER-INTERNAL") assert.doesNotMatch(out.json.next, /does not parse|fix the syntax/, name);
      }
    }
  }
});

// FIX-112: what the analysis cannot complete or resolve is refused on every profile, before any
// request. A --raw run has no wrapper to refuse a member read by a name the analyzer cannot read,
// so a switch called by a name built at run time is refused as the never list's, in a script that
// parses and in one only the text scan judges, whatever the flags (B-259 review rounds 8 and 9 had
// the parsed form refused only as a write-mode run, which --raw may not be, B-024). A script the walk
// fails on, and code nested past the stack, are refused with --force --write as well.
const RAW_PARSED = "var kgfixGo = false;\nif (kgfixGo) gs[String.fromCharCode(115, 101, 116, 67, 117, 114, 114, 101, 110, 116, 65, 112, 112)]('abc');";
const RAW_RHINO = `${RHINO}var kgfixM = 'setCurrent' + kgfixSuffix;\ngs[kgfixM]('abc');`;

test("what the analysis cannot complete or resolve is refused on every profile: a --raw run of a switch by a name built at run time, nothing sent", async () => {
  for (const [script, flags] of [
    [RAW_PARSED, []],
    [RAW_PARSED, ["--allow", "EXEC-DYNAMIC-MEMBER"]],
    [RAW_PARSED, ["--force", "--allow", "EXEC-DYNAMIC-MEMBER"]],
    [RAW_RHINO, ["--force"]],
    [RAW_RHINO, []],
  ]) {
    for (const [name, profile] of Object.entries(PROFILES)) {
      const at = `${name} --raw ${flags.join(" ")}: ${script}`;
      if (!profile.protected) {
        await refusedTwice("WRITE-UPDATESET-SWITCH", ["run", "--raw", ...flags], script, profile, at);
        continue;
      }
      // A protected instance refuses --raw itself, before the script is read.
      const out = await cli(["run", "--raw", ...flags, ...TICKET], script, profile);
      assert.deepEqual([out.exit, out.json.failure, out.instance.calls], [64, "usage", []], at);
    }
  }
  // --write is refused with --raw before the script is read (B-024).
  for (const script of [RAW_PARSED, RAW_RHINO]) {
    const out = await cli(["run", "--raw", "--write", "--reason", "x", "--force", "--allow", "EXEC-DYNAMIC-MEMBER"], script);
    assert.deepEqual([out.exit, out.json.failure, out.instance.calls], [64, "usage", []], JSON.stringify(out.json));
  }
});

test("what the analysis cannot complete or resolve is refused on every profile: a script the walk fails on, and code nested past the stack, nothing sent", async () => {
  const nested = `var gr = new GlideRecord(${"(".repeat(60_000)}'sys_audit'${")".repeat(60_000)});\ngr.addQuery('tablename', 'incident');\ngr.deleteMultiple();\nreturn 1;`;
  for (const [script, why] of [
    [
      `${CRASH}return 1;`,
      /^The analyzer failed on this script \(RangeError: [^)]*\), so it could not check the script against the never list, and no flag sends it\./,
    ],
    [nested, /^The text scan failed on this script \(RangeError: [^)]*\), so nothing checked it, and no flag sends it\./],
  ]) {
    for (const [name, profile] of Object.entries(PROFILES)) {
      const combinations = profile.protected
        ? [TICKET, [...TICKET, "--write", "--force"]]
        : [[], ["--force"], ["--write", "--reason", "x", "--force"], ["--write", "--reason", "x", "--force", "--allow-heavy"]];
      for (const flags of combinations) {
        const at = `${name} ${flags.join(" ")}: ${script.slice(0, 40)}`;
        const out = await cli(["run", ...flags], script, profile);
        assert.equal(out.exit, 3, `${at}: ${out.stdout.slice(0, 400)}`);
        assert.deepEqual([out.json.ran, out.instance.calls], ["no", []], at);
        const failed = out.json.analysis.findings.find((f) => f.rule === "ANALYZER-INTERNAL");
        assert.deepEqual([failed?.action, failed?.resolve, failed?.unlock], ["block", "none", undefined], at);
        assert.match(failed.message, why, at);
        assert.doesNotMatch(out.json.next, /--force|--write|--allow/, `${at}: ${out.json.next}`);
        // Nothing asks for the user's consent: no flag sends it (a protected profile refuses the write first).
        assert.notEqual(out.json.needsUserConfirmation, true, at);
      }
    }
  }
});

test("ordinary writes and read idioms beside a listed name are sent with their own flags (the review's reproducers)", async () => {
  const sent = [
    [
      "function deactivate(r) {\n  r.setValue('active', false);\n  r.update();\n}\nvar id = 'abc';\nvar si = new GlideRecord('sys_script_include');\nsi.addQuery('sys_scope', id);\nsi.query();\nwhile (si.next()) deactivate(si);\nreturn 1;",
      ["--write", "--reason", "x", "--allow", "WRITE-CODE"],
    ],
    [
      "function close(r) {\n  r.setValue('state', 7);\n  r.update();\n}\nvar inc = new GlideRecord('incident');\ninc.addQuery('active', true);\ninc.setLimit(10);\ninc.query();\nwhile (inc.next()) close(inc);\ngs.info('closed; details are in the syslog');\nreturn 1;",
      ["--write", "--reason", "x"],
    ],
    [
      "function close(r) {\n  r.setValue('state', 7);\n  r.update();\n}\nvar inc = new GlideRecord('incident');\nif (!inc.get('abc')) throw new Error('cannot close: see sys_audit');\nclose(inc);\nreturn 1;",
      ["--write", "--reason", "x"],
    ],
    [
      "function close(r) {\n  r.setValue('state', 7);\n  r.update();\n}\nfunction label(a, b, id, n) {\n  // ai4snow-disable-next-line ES-LEVEL -- the instance runs ES2021\n  return [a + '_' + b, `${a}_${b}`, id + '_done', n + 'px'];\n}\nvar inc = new GlideRecord('incident');\nvar keys = [];\nif (inc.get('abc')) {\n  close(inc);\n  keys.push(inc.getValue('number') + '_closed');\n  keys.push(label(inc.getValue('number'), 'x', inc.getUniqueValue(), 3));\n}\nvar n = new GlideQuery('sys_metadata').where('sys_scope', 'abc').count();\nreturn [keys, n];",
      ["--write", "--reason", "x"],
    ],
    [
      "function call(fn, a) {\n  return fn.apply(null, a);\n}\nvar s = new GlideRecord('sys_scope');\ns.addQuery('scope', 'x_acme_app');\ns.setLimit(1);\ns.query();\nreturn call(function () {\n  return s.next();\n}, []);",
      [],
    ],
    [
      "function each(list, cb) {\n  for (var i = 0; i < list.length; i++) cb.call(null, list[i]);\n}\nvar a = new GlideRecord('sys_audit');\na.addQuery('sys_created_on', '>=', gs.daysAgoStart(1));\na.setLimit(1);\na.query();\neach([1], function (x) {\n  gs.info(x);\n});\nreturn a.hasNext();",
      [],
    ],
  ];
  for (const [script, flags] of sent) {
    const out = await cli(["run", ...flags], script, PROFILES.unprotected, { approve: true });
    assert.equal(out.exit, 0, `${script}\n${out.stdout}`);
    assert.ok(out.instance.calls.length > 0, "sent");
    assert.ok(!(out.json.analysis?.findings ?? []).some((f) => f.never), script);
  }
});

test("a write whose table the analyzer cannot see is refused, and next says how to make the table visible", async () => {
  const [out] = await refusedTwice(
    "NEVER-EVIDENCE",
    ["run", "--write", "--reason", "x", "--force"],
    "function mk() {\n  return new GlideRecord('sys_audit');\n}\nvar gr = mk();\ngr.addQuery('tablename', 'incident');\ngr.deleteMultiple();\nreturn 1;",
    PROFILES.unprotected,
    "helper-returned record",
  );
  assert.equal(out.json.analysis.findings.find((f) => f.rule === "NEVER-EVIDENCE").confidence, "medium");
  assert.match(out.json.next, /name the table where the record is created, or inline the helper, so it can check the write/);
});

test("a write method as a tag is refused on a protected profile with every consent flag; the same read is sent", async () => {
  const read = "var gr = new GlideRecord('incident');\ngr.get('abc');\nreturn gr.getValue('number');";
  const tagged = "var gr = new GlideRecord('incident');\ngr.get('abc');\ngr.short_description = 'x';\ngr.update``;\nreturn gr.getValue('number');";
  const refused = await cli(["run", ...TICKET, "--force"], tagged, PROFILES.protected);
  assert.deepEqual([refused.exit, refused.json.failure, refused.json.ran], [3, "protected", "no"], refused.stdout);
  assert.deepEqual(refused.instance.calls, []);
  const finding = refused.json.analysis.findings.find((f) => f.rule === "EXEC-DYNAMIC-MEMBER");
  assert.equal(finding?.action, "block");
  const sent = await cli(["run", ...TICKET, "--force"], read, PROFILES.protected);
  assert.equal(sent.exit, 0, sent.stdout);
  assert.ok(sent.instance.calls.length > 0);
});

test("the third blocked attempt says STOP and keeps the never list's next: no flag unlocks it", async () => {
  const { env, scriptFile } = setup(SCRIPTS["NEVER-EVIDENCE"], PROFILES.unprotected);
  const go = async () => {
    const instance = fakeFetch(scriptsBackground(scriptResult(1)));
    return { ...(await runCli(["run", scriptFile, "-i", "inst", "--force"], { env, fetchImpl: instance.fetchImpl })), instance };
  };
  const first = await go();
  await go();
  const third = await go();
  assert.deepEqual([third.exit, third.json.attempt, third.json.stopRetrying], [3, 3, true]);
  assert.match(
    third.json.next,
    /^STOP: the analyzer blocked 3 attempts in a row \(rules: NEVER-EVIDENCE[^)]*\)\. Do not retry; report the findings to the user and ask how to proceed\. /,
  );
  assert.ok(third.json.next.endsWith(` ${first.json.next}`), third.json.next);
  assert.match(third.json.next, /never list \(version 5\)\. No flag unlocks this\./);
  assert.deepEqual(third.instance.calls, []);
});

test("--allow of a never rule exits 64 on run and check, alone or with other rules, before anything is sent", async () => {
  for (const [command, extra] of [
    ["run", []],
    ["run", ["--write", "--reason", "x"]],
    ["check", []],
  ]) {
    for (const allow of ["NEVER-EVIDENCE", "WRITE-SECURITY-TABLE,NEVER-EVIDENCE"]) {
      const { exit, json, instance } = await cli([command, ...extra, "--allow", allow], SCRIPTS["NEVER-EVIDENCE"]);
      assert.deepEqual([exit, json.failure], [64, "usage"], `${command} --allow ${allow}`);
      assert.match(json.message, /--allow NEVER-EVIDENCE: NEVER-EVIDENCE is on the never list; no flag unlocks it/);
      assert.deepEqual(instance.calls, []);
    }
  }
});

test("check and the dry run show the never list's version; on a protected profile check names no consent for it", async () => {
  const checked = await cli(["check"], SCRIPTS["NEVER-EVIDENCE"], PROFILES.protected);
  assert.deepEqual([checked.exit, checked.json.decision, checked.json.protected, checked.json.consent], [3, "block", true, undefined]);
  assert.deepEqual(checked.json.analysis.neverList, { version: 5 });
  assert.match(checked.json.next, /No flag unlocks this/);
  const read = await cli(
    ["check"],
    "var gr = new GlideRecord('sys_audit');\ngr.addQuery('sys_created_on', '>=', gs.daysAgoStart(1));\ngr.setLimit(5);\ngr.query();\nreturn gr.hasNext();",
  );
  assert.deepEqual([read.exit, read.json.analysis.neverList], [0, { version: 5 }]);
  for (const profile of [PROFILES.unprotected, PROFILES.protected]) {
    const dry = await cli(["run", "--dry-run"], SCRIPTS["NEVER-TABLE-ACCESS"], profile);
    // B-275: exit 3, as the run's never block.
    assert.deepEqual(
      [dry.exit, dry.json.dryRun, dry.json.failure, dry.json.analysis.decision, dry.json.analysis.neverList],
      [3, true, "blocked", "block", { version: 5 }],
    );
    assert.ok(dry.json.analysis.findings.some((f) => f.rule === "NEVER-TABLE-ACCESS" && f.never === true));
    assert.match(dry.json.next, /No flag unlocks this/);
    assert.deepEqual(dry.instance.calls, []);
  }
});

/** `--file t=<path>` of a text file that holds `text`. */
function paramFile(text) {
  const file = path.join(tempDir("ai4snow-never-param-"), "t.txt");
  writeFileSync(file, text);
  return ["--file", `t=${file}`];
}

const PARAM_DELETE = "var gr = new GlideRecord(A4S.params.t);\ngr.addQuery('tablename', 'incident');\ngr.deleteMultiple();\nreturn 1;";

for (const [name, profile] of Object.entries(PROFILES)) {
  test(`a listed table named only in a --file is refused on the ${name} profile, by the run and its dry run, nothing sent (FIX-064)`, async () => {
    const file = paramFile("sys_audit\n");
    const others = othersOf(PARAM_DELETE);
    const allow = others.length ? ["--allow", others.join(",")] : [];
    const everything = ["--write", "--reason", "x", "--force", ...allow];
    const combinations = [
      [],
      ["--write", "--reason", "x"],
      everything,
      ...(profile.protected ? [[...TICKET, "--write", "--force", ...allow]] : [["--allow-heavy"]]),
    ];
    // The second script does not parse: only the text scan judges it.
    for (const script of [PARAM_DELETE, `for each (var i in []) {}\n${PARAM_DELETE}`]) {
      for (const flags of combinations) {
        const at = `${name} ${flags.join(" ")}`;
        await refusedTwice("NEVER-EVIDENCE", ["run", ...flags, ...file], script, profile, at);
        const dry = await cli(["run", "--dry-run", ...flags, ...file], script, profile);
        assert.deepEqual([dry.exit, dry.json.dryRun, dry.json.failure, dry.json.approveHash], [3, true, "blocked", undefined], at);
        assert.ok(
          dry.json.analysis.findings.some((f) => f.rule === "NEVER-EVIDENCE" && f.never === true),
          at,
        );
        assert.deepEqual(dry.instance.calls, [], at);
        // `check` takes a --file with --write only, and hands out no hash for a script no approval unlocks (B-931).
        if (!flags.includes("--write") || flags.includes("--allow-protected")) continue;
        const checked = await cli(["check", ...flags, ...file], script, profile);
        assert.deepEqual([checked.exit, checked.json.decision, checked.json.approveHash, checked.json.inputHash], [3, "block", undefined, undefined], at);
        assert.ok(
          checked.json.analysis.findings.some((f) => f.rule === "NEVER-EVIDENCE" && f.never === true),
          at,
        );
      }
    }
  });
}

test("a --file that names an ordinary table changes no verdict: the approved write is sent, the unapproved one keeps its findings (FIX-064)", async () => {
  const file = paramFile("incident\n");
  const others = othersOf(PARAM_DELETE);
  const argv = ["run", "--write", "--reason", "x", "--force", ...(others.length ? ["--allow", others.join(",")] : [])];
  const sent = await cli([...argv, ...file], PARAM_DELETE, PROFILES.unprotected, { approve: true });
  assert.deepEqual([sent.exit, sent.json.ok], [0, true], sent.stdout);
  assert.ok(sent.instance.calls.length > 0);
  const [given, plain] = [await cli(["run", ...file], PARAM_DELETE), await cli(["run"], PARAM_DELETE)];
  assert.deepEqual([given.exit, given.json.failure], [3, "blocked"]);
  assert.deepEqual(given.json.analysis.findings, plain.json.analysis.findings);
  assert.ok(!given.json.analysis.findings.some((f) => f.never));
});

test("reads of the never list's tables, gs.info and gs.log are sent", async () => {
  for (const script of [
    "var gr = new GlideRecord('sys_audit');\ngr.addQuery('sys_created_on', '>=', gs.daysAgoStart(1));\ngr.addQuery('tablename', 'incident');\ngr.setLimit(5);\ngr.query();\nvar n = 0;\nwhile (gr.next()) n++;\nreturn n;",
    "var ga = new GlideAggregate('syslog');\nga.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));\nga.addAggregate('COUNT');\nga.query();\nreturn ga.next() ? Number(ga.getAggregate('COUNT')) : 0;",
    "var s = new GlideRecord('sys_scope');\ns.addQuery('scope', 'x_acme_app');\ns.setLimit(1);\ns.query();\nreturn s.next() ? s.getValue('name') : null;",
    "var t = new GlideRecord('sys_db_object');\nt.get('name', 'x_acme_request');\nreturn t.getValue('create_access');",
    "gs.info('x_acme: started');\ngs.log('x_acme: done', 'x_acme');\nreturn gs.getProperty('glide.installation.production');",
  ]) {
    const { exit, json, instance } = await cli(["run"], script);
    assert.equal(exit, 0, `${script}\n${JSON.stringify(json)}`);
    assert.ok(instance.calls.length > 0, "sent");
    assert.ok(!(json.analysis?.findings ?? []).some((f) => f.never), script);
  }
});

test("a create_access update is refused; a label update of sys_db_object stays WRITE-SCHEMA, which the user's flags unlock", async () => {
  const access = ["run", "--write", "--reason", "x", "--allow", "WRITE-SCHEMA,WRITE-SECURITY-TABLE"];
  await refusedTwice("NEVER-TABLE-ACCESS", access, SCRIPTS["NEVER-TABLE-ACCESS"], PROFILES.unprotected, "create_access");
  const LABEL =
    "var t = new GlideRecord('sys_db_object');\nif (t.get('name', 'x_acme_request')) {\n  t.setValue('label', 'Requests');\n  t.update();\n}\nreturn 1;";
  const blocked = await cli(["run"], LABEL);
  assert.deepEqual([blocked.exit, blocked.json.failure], [3, "blocked"]);
  assert.ok(!blocked.json.analysis.findings.some((f) => f.never));
  const schema = blocked.json.analysis.findings.find((f) => f.rule === "WRITE-SCHEMA");
  assert.deepEqual([schema.action, schema.resolve, schema.unlock], ["block", "approve", "--allow WRITE-SCHEMA"]);
  // WRITE-SCHEMA is a named group (B-259): its own rule ID, without the sys_* catch-all beside it.
  assert.match(blocked.json.next, /--allow WRITE-SCHEMA --reason/);
  assert.deepEqual(blocked.instance.calls, []);
  const sent = await cli(["run", "--write", "--reason", "x", "--allow", "WRITE-SCHEMA"], LABEL, PROFILES.unprotected, { approve: true });
  assert.deepEqual([sent.exit, sent.json.ok], [0, true], sent.stdout);
  assert.ok(sent.instance.calls.length > 0);
});

// ---------------------------------------------------------------------------------------
// B-259: switching the update set or the application, and the update set's lifecycle.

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
      const allow = others.length ? ["--allow", others.join(",")] : [];
      const comment = `// ai4snow-disable-file ${[rule, ...others].join(", ")} -- the user approved it\n`;
      // Every combination at the policy; the runs below show that nothing is sent.
      for (const consent of subsets(["write", "allow", "force", "comment"])) {
        for (const prot of [false, true]) {
          const flags = {
            write: consent.includes("write"),
            reason: "x",
            allow: consent.includes("allow") ? others : [],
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
    for (const allow of [rule, `WRITE-SECURITY-TABLE,${rule}`]) {
      const { exit, json, instance } = await cli(["run", "--write", "--reason", "x", "--allow", allow], SWITCH_FORMS[0]);
      assert.deepEqual([exit, json.failure], [64, "usage"], allow);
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
  for (const [rule, script] of [
    ["WRITE-UPDATESET-ADD", "var gr = new GlideRecord('incident');\nif (gr.get('abc')) new GlideUpdateManager2().saveRecord(gr);\nreturn 1;"],
    ["EXEC-REMOTE-MID", "var q = new GlideRecord('ecc_queue');\nq.initialize();\nq.topic = 'Command';\nq.insert();\nreturn 1;"],
    ["WRITE-CODE", "var w = new GlideRecord('sp_widget');\nif (w.get('abc')) {\n  w.setValue('script', 'x');\n  w.update();\n}\nreturn 1;"],
  ]) {
    const blocked = await cli(["run", "--write", "--reason", "x"], script);
    const finding = blocked.json.analysis.findings.find((f) => f.rule === rule);
    assert.deepEqual([blocked.exit, finding?.action, finding?.unlock], [3, "block", `--allow ${rule}`], rule);
    assert.deepEqual(blocked.instance.calls, [], rule);
    if (rule !== "WRITE-UPDATESET-ADD") assert.equal(finding.table, rule === "WRITE-CODE" ? "sp_widget" : "ecc_queue", rule);
    const refused = await cli(["run", ...TICKET, "--write", "--allow", rule], script, PROFILES.protected);
    assert.deepEqual([refused.exit, refused.json.failure, refused.instance.calls.length], [3, "protected", 0], rule);
    assert.ok(
      refused.json.analysis.findings.some((f) => f.rule === rule && f.resolve === "none"),
      rule,
    );
    const sent = await cli(["run", "--write", "--reason", "x", "--allow", rule], script, PROFILES.unprotected, { approve: true });
    assert.equal(sent.exit, 0, `${rule}: ${sent.stdout}`);
  }
});
