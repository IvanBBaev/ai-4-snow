// The shared parts of the never list's CLI tests (test/cli/never-*.test.js): one form of each rule, the profiles
// and what each test runs and asserts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { RULE_CATALOG, judgeScript } from "../../build/analyzer/verdict.js";
import { approveBinding, approveHash } from "../../build/approve-hash.js";
import { NEVER_RULES } from "../../build/never/index.js";
import { runCli, testEnv, writeInstance } from "./cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "./fake-fetch.mjs";
import { tempDir } from "./tmp.mjs";
import { approvalsOf } from "./approve.mjs";

/** One form of each rule: joined, in another case, through a variable or `global.GlideRecord`. */
export const SCRIPTS = {
  "WRITE-POLICY-PROPERTY": "gs.setProperty('AI4SNOW.' + 'POLICY', 'x');\nreturn 1;",
  "NEVER-EVIDENCE": "var name = 'sys_' + 'audit';\nvar gr = new GlideRecord(name);\ngr.addQuery('tablename', 'incident');\ngr.deleteMultiple();\nreturn 1;",
  "NEVER-CONTROL": "gs.setProperty('GLIDE.ROLLBACK.' + 'x_acme', 'x');\nreturn 1;",
  "NEVER-PLATFORM-APP": "var app = new global.GlideRecord('SYS_APP');\napp.get('abc');\napp.setValue('name', 'x');\napp.update();\nreturn 1;",
  "NEVER-TABLE-ACCESS":
    "var t = new GlideRecord('sys_db_object');\nt.get('name', 'x_acme_request');\nt.setValue('create_access', false);\nt.update();\nreturn 1;",
  "WRITE-UPDATESET-SWITCH": "var us = new global.GlideUpdateSet();\nus.set('abc');\nreturn 1;",
  "WRITE-UPDATESET-LIFECYCLE": "var s = new GlideRecord('SYS_UPDATE_' + 'SET');\ns.get('abc');\ns.state = 'complete';\ns.update();\nreturn 1;",
  "NEVER-GRANT":
    "var name = 'sys_user_' + 'has_role';\nvar g = new global.GlideRecord(name);\ng.initialize();\ng.user = gs.getUserID();\ng.role = 'abc';\ng.insert();\nreturn 1;",
  "NEVER-IMPERSONATE": "var s = gs.getSession();\ns['imper' + 'sonate']('abc');\nreturn 1;",
  "NEVER-DECRYPT": "var E = global.GlideEncrypter;\nreturn new E().decrypt('kgfix');",
  "NEVER-CREDENTIAL": "var p = new GlideRecord('SYS_Auth_Profile_Basic');\np.initialize();\np.name = 'kgfix';\np.insert();\nreturn 1;",
};

/** The profiles, by protection and class. */
export const PROFILES = {
  unprotected: { protected: false, dataClass: "synthetic" },
  protected: { protected: true, dataClass: "internal" },
  confidential: { protected: false, dataClass: "confidential" },
};

export const TICKET = ["--allow-protected", "--reason", "the user confirmed", "--ticket", "CHG0000001"];

export function setup(script, profile) {
  const env = testEnv();
  writeInstance(env, "inst", { protected: profile.protected, dataClass: profile.dataClass });
  const scriptFile = path.join(tempDir("ai4snow-never-"), "q.js");
  writeFileSync(scriptFile, script);
  return { env, scriptFile };
}

/**
 * `approve`: a write goes as the user approved its dry run (B-931: a write outside a story needs its approveHash).
 * `inputHash`: the run's B-017 input hash, as B-931's gate sees it (`observeApproval`).
 */
export async function cli(argv, script, profile = PROFILES.unprotected, { approve = false } = {}) {
  const { env, scriptFile } = setup(script, profile);
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  let inputHash;
  const seams = { observeApproval: (approval) => (inputHash = approval.input?.hash) };
  const out = await runCli([argv[0], scriptFile, "-i", "inst", ...argv.slice(1)], { env, fetchImpl: instance.fetchImpl, approve, seams });
  return { ...out, instance, inputHash };
}

/** The tier-X findings besides the never rule's that the script triggers. */
const otherFindings = (script) =>
  judgeScript(script, { flags: { write: false, allow: [], force: false, allowProtected: false }, context: { protected: false }, all: true }).findings.filter(
    (f) => RULE_CATALOG.get(f.rule)?.tier === "X" && !NEVER_RULES.has(f.rule),
  );

/** Their rules: what a comment could name. */
export const othersOf = (script) => [...new Set(otherFindings(script).map((f) => f.rule))];

/** The entries that approve them, one for each rule and table (B-260). */
export const allowOthers = (script) => approvalsOf(otherFindings(script));

/** One `--allow` for each entry. */
export const allowFlags = (script) => allowOthers(script).flatMap((entry) => ["--allow", entry]);

export function assertRefused(rule, { exit, json, instance }, at) {
  assert.equal(exit, 3, at);
  assert.deepEqual([json.failure, json.ran], ["blocked", "no"], at);
  assert.deepEqual(instance.calls, [], `${at}: nothing is sent`);
  const finding = json.analysis.findings.find((f) => f.rule === rule);
  assert.deepEqual([finding?.action, finding?.resolve, finding?.unlock, finding?.never], ["block", "none", undefined, true], at);
  assert.match(json.next, /No flag unlocks this\./, at);
  assert.ok(json.next.includes(rule) && !json.next.includes("--"), `${at}: ${json.next}`);
  assert.equal(json.analysis.neverList.version, 10, at);
  assert.equal(json.needsUserConfirmation, undefined, at);
}

/**
 * `run` refused by the never list, then again with `--approve` and the run's own approveHash (B-931): the hash of
 * exactly what it would send, which no output hands out for it, unlocks nothing either. Both outputs, in that order.
 */
export async function refusedTwice(rule, argv, script, profile, at) {
  const refused = await cli(argv, script, profile);
  assertRefused(rule, refused, at);
  const approved = await cli([...argv, "--approve", approveHash(approveBinding(refused.inputHash))], script, profile);
  assert.equal(approved.inputHash, refused.inputHash, `${at}: the run's own hash`);
  assertRefused(rule, approved, `${at} --approve`);
  return [refused, approved];
}

/** A Rhino-only line the parser refuses. */
export const RHINO = "for each (var kgfix in [1]) {}\n";

/** A record of the table inserted, and a field of one updated: literal and through an alias. */
export const insertOf = (table) => [
  `var r = new GlideRecord('${table}');\nr.initialize();\nr.insert();\nreturn 1;`,
  `var t = '${table}';\nvar r = new global.GlideRecord(t);\nr.initialize();\nr.insert();\nreturn 1;`,
];
export const updateOf = (table, field) => [
  `var r = new GlideRecord('${table}');\nif (r.get('abc')) {\n  r.setValue('${field}', 'x');\n  r.update();\n}\nreturn 1;`,
  `var t = '${table}';\nvar f = '${field}';\nvar r = new global.GlideRecord(t);\nif (r.get('abc')) {\n  r.setValue(f, 'x');\n  r.update();\n}\nreturn 1;`,
];

/**
 * One test per entry, `{ what: [rule, scripts] }`: each script is refused on every profile with every flag
 * combination and a comment, by the text scan, a preview, `check` and `--raw`, and nothing is sent.
 */
export function refusedEverywhere(entries) {
  for (const [what, [rule, scripts]] of Object.entries(entries)) {
    test(`${what} (${rule}), literal and aliased: refused on every profile with every flag combination, nothing sent (B-946)`, async () => {
      for (const script of scripts) {
        const others = othersOf(script);
        const allow = allowFlags(script);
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
}
