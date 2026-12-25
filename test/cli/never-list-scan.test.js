// B-019, FIX-112, FIX-064: the never list at the CLI, the parts that read a script the analysis cannot complete, a --file, and the
// shape of the refusal (split from never-list.test.js so a test file stays under the time it may take, FIX-151).
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { runCli } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";
import { PROFILES, RHINO, SCRIPTS, TICKET, allowFlags, cli, refusedTwice, setup } from "../support/never-cli.mjs";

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
      ["--write", "--reason", "x", "--allow", "WRITE-CODE:sys_script_include"],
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
  assert.match(third.json.next, /never list \(version 10\)\. No flag unlocks this\./);
  assert.deepEqual(third.instance.calls, []);
});

test("--allow of a never rule exits 64 on run and check, alone or with other rules, before anything is sent", async () => {
  for (const [command, extra] of [
    ["run", []],
    ["run", ["--write", "--reason", "x"]],
    ["check", []],
  ]) {
    for (const allow of [["NEVER-EVIDENCE"], ["WRITE-SECURITY-TABLE", "NEVER-EVIDENCE"]]) {
      const { exit, json, instance } = await cli([command, ...extra, ...allow.flatMap((rule) => ["--allow", rule])], SCRIPTS["NEVER-EVIDENCE"]);
      assert.deepEqual([exit, json.failure], [64, "usage"], `${command} --allow ${allow.join(" ")}`);
      assert.match(json.message, /--allow NEVER-EVIDENCE: NEVER-EVIDENCE is on the never list; no flag unlocks it/);
      assert.deepEqual(instance.calls, []);
    }
  }
});

test("check and the dry run show the never list's version; on a protected profile check names no consent for it", async () => {
  const checked = await cli(["check"], SCRIPTS["NEVER-EVIDENCE"], PROFILES.protected);
  assert.deepEqual([checked.exit, checked.json.decision, checked.json.protected, checked.json.consent], [3, "block", true, undefined]);
  assert.deepEqual(checked.json.analysis.neverList, { version: 10 });
  assert.match(checked.json.next, /No flag unlocks this/);
  const read = await cli(
    ["check"],
    "var gr = new GlideRecord('sys_audit');\ngr.addQuery('sys_created_on', '>=', gs.daysAgoStart(1));\ngr.setLimit(5);\ngr.query();\nreturn gr.hasNext();",
  );
  assert.deepEqual([read.exit, read.json.analysis.neverList], [0, { version: 10 }]);
  for (const profile of [PROFILES.unprotected, PROFILES.protected]) {
    const dry = await cli(["run", "--dry-run"], SCRIPTS["NEVER-TABLE-ACCESS"], profile);
    // B-275: exit 3, as the run's never block.
    assert.deepEqual(
      [dry.exit, dry.json.dryRun, dry.json.failure, dry.json.analysis.decision, dry.json.analysis.neverList],
      [3, true, "blocked", "block", { version: 10 }],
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
    const allow = allowFlags(PARAM_DELETE);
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

test("a --file that names an ordinary table: the approved write is sent, and without the approval both runs are blocked with the same findings but WRITE-UNRESOLVED-TABLE, approvable with the --file and held without it (FIX-064, FIX-159)", async () => {
  const file = paramFile("incident\n");
  const argv = ["run", "--write", "--reason", "x", "--force", ...allowFlags(PARAM_DELETE)];
  const sent = await cli([...argv, ...file], PARAM_DELETE, PROFILES.unprotected, { approve: true });
  assert.deepEqual([sent.exit, sent.json.ok], [0, true], sent.stdout);
  assert.ok(sent.instance.calls.length > 0);
  const [given, plain] = [await cli(["run", ...file], PARAM_DELETE), await cli(["run"], PARAM_DELETE)];
  for (const run of [given, plain]) {
    assert.deepEqual([run.exit, run.json.failure], [3, "blocked"]);
    assert.ok(!run.json.analysis.findings.some((f) => f.never));
  }
  // The --file makes the table one the run's parameters name, the only one whose write keeps its consent (FIX-159).
  const unresolved = (run) => run.json.analysis.findings.filter((f) => f.rule === "WRITE-UNRESOLVED-TABLE");
  assert.deepEqual(
    unresolved(given).map((f) => [f.action, f.resolve, f.unlock]),
    [["block", "approve", "--allow WRITE-UNRESOLVED-TABLE"]],
  );
  assert.deepEqual(
    unresolved(plain).map((f) => [f.action, f.resolve, f.unlock]),
    [["block", "none", undefined]],
  );
  const rest = (run) => run.json.analysis.findings.filter((f) => f.rule !== "WRITE-UNRESOLVED-TABLE");
  assert.deepEqual(rest(given), rest(plain));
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
  const access = ["run", "--write", "--reason", "x", "--allow", "WRITE-SCHEMA:sys_db_object", "--allow", "WRITE-SECURITY-TABLE:sys_db_object"];
  await refusedTwice("NEVER-TABLE-ACCESS", access, SCRIPTS["NEVER-TABLE-ACCESS"], PROFILES.unprotected, "create_access");
  const LABEL =
    "var t = new GlideRecord('sys_db_object');\nif (t.get('name', 'x_acme_request')) {\n  t.setValue('label', 'Requests');\n  t.update();\n}\nreturn 1;";
  const blocked = await cli(["run"], LABEL);
  assert.deepEqual([blocked.exit, blocked.json.failure], [3, "blocked"]);
  assert.ok(!blocked.json.analysis.findings.some((f) => f.never));
  const schema = blocked.json.analysis.findings.find((f) => f.rule === "WRITE-SCHEMA");
  assert.deepEqual([schema.action, schema.resolve, schema.unlock], ["block", "approve", "--allow WRITE-SCHEMA:sys_db_object"]);
  // WRITE-SCHEMA is a named group (B-259): its own rule ID, without the sys_* catch-all beside it.
  assert.match(blocked.json.next, /--allow WRITE-SCHEMA:sys_db_object --reason/);
  assert.deepEqual(blocked.instance.calls, []);
  const sent = await cli(["run", "--write", "--reason", "x", "--allow", "WRITE-SCHEMA:sys_db_object"], LABEL, PROFILES.unprotected, { approve: true });
  assert.deepEqual([sent.exit, sent.json.ok], [0, true], sent.stdout);
  assert.ok(sent.instance.calls.length > 0);
});
