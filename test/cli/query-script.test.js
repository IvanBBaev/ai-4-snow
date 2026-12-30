// B-018 (OD-68 E8-Q2): a `javascript:` value in a query runs on the instance when the query runs.
// The audit's R3, a "read" whose query deletes, is refused on a protected profile and blocked
// elsewhere on every path; an allow-listed helper passes on both.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";

const RULE = "EXEC-QUERY-SCRIPT";
/** The fixtures query x_acme_ticket: its approval names the table (B-260). */
const ENTRY = `${RULE}:x_acme_ticket`;
/** R3's query deletes every row: the write's own approval, beside --write (FIX-266). */
const BULK = "WRITE-UNFILTERED-BULK:x_acme_ticket";
/** What a protected instance refuses of R3. */
const REFUSED = [RULE, "WRITE-BULK", "WRITE-UNFILTERED-BULK", "WRITE-UPDATESET"];
const R3 = [
  "var gr = new GlideRecord('x_acme_ticket');",
  "gr.addEncodedQuery(\"active=true^sys_id=javascript:(function(){var g = new GlideRecord('x_acme_ticket'); g.deleteMultiple(); return '';})()\");",
  "gr.setLimit(10);",
  "gr.query();",
  "var n = 0;",
  "while (gr.next()) n++;",
  "return n;",
].join("\n");
const READS = {
  "gs.daysAgoStart(7)":
    "var gr = new GlideRecord('x_acme_ticket');\ngr.addEncodedQuery('sys_updated_on>=javascript:gs.daysAgoStart(7)');\ngr.setLimit(10);\ngr.query();\nreturn gr.next();",
  "gs.hoursAgoStart(1)":
    "var ga = new GlideAggregate('x_acme_ticket');\nga.addQuery('sys_created_on', '>=', 'javascript:gs.hoursAgoStart(1)');\nga.addAggregate('COUNT');\nga.query();\nreturn ga.next() ? Number(ga.getAggregate('COUNT')) : 0;",
};
const CONFIRM = ["--allow-protected", "--reason", "the user confirmed in chat", "--ticket", "CHG0000001"];

function setup(script) {
  const env = testEnv();
  writeInstance(env, "dev");
  writeInstance(env, "prod", { protected: true });
  const file = path.join(tempDir("ai4snow-qs-"), "q.js");
  writeFileSync(file, script);
  return { env, file };
}

/** `approve`: a run the user approved after its dry run (B-931: a write outside a story needs its approveHash). */
async function cli(script, argv, { approve = false } = {}) {
  const { env, file } = setup(script);
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const out = await runCli([argv[0], file, ...argv.slice(1)], { env, fetchImpl: instance.fetchImpl, approve });
  return { ...out, instance };
}

const finding = (json) => (json.analysis ?? json).findings.find((f) => f.rule === RULE);

test("R3 on a protected profile: run, confirmed or not, and check refuse a read whose query deletes; nothing is sent", async () => {
  for (const extra of [CONFIRM, []]) {
    const { exit, json, instance, stdout } = await cli(R3, ["run", "-i", "prod", ...extra]);
    assert.equal(exit, 3);
    assert.deepEqual([json.failure, json.ran, json.needsUserConfirmation], ["protected", "no", false]);
    assert.deepEqual([...json.analysis.refused].sort(), REFUSED);
    assert.deepEqual([finding(json).resolve, finding(json).table, finding(json).unlock], ["none", "x_acme_ticket", undefined]);
    assert.match(json.next, /EXEC-QUERY-SCRIPT.* never run on a protected instance: it is read-only, and no flag unlocks that\./);
    assert.deepEqual(instance.calls, []);
    assert.ok(!stdout.includes("allow-protected"));
  }
  const checked = await cli(R3, ["check", "-i", "prod"]);
  assert.equal(checked.exit, 3);
  assert.deepEqual([checked.json.decision, [...checked.json.analysis.refused].sort()], ["block", REFUSED]);
  assert.deepEqual(checked.instance.calls, []);
  const allowed = await cli(R3, ["run", "-i", "prod", ...CONFIRM, "--allow", ENTRY]);
  assert.deepEqual([allowed.exit, allowed.json.failure], [3, "protected"]);
  assert.deepEqual(allowed.instance.calls, []);
});

test("R3 on an unprotected or a missing profile: blocked naming --allow EXEC-QUERY-SCRIPT; --write, --force, --raw and a comment do not send it", async () => {
  const blocked = await cli(R3, ["run", "-i", "dev"]);
  assert.equal(blocked.exit, 3);
  assert.deepEqual([blocked.json.failure, blocked.json.ran], ["blocked", "no"]);
  assert.deepEqual([finding(blocked.json).action, finding(blocked.json).unlock, finding(blocked.json).table], ["block", `--allow ${ENTRY}`, "x_acme_ticket"]);
  assert.match(blocked.json.next, /rerun with --write --allow EXEC-QUERY-SCRIPT:x_acme_ticket --allow WRITE-UNFILTERED-BULK:x_acme_ticket --reason "<why>"/);
  assert.deepEqual(blocked.instance.calls, []);
  for (const extra of [["--write", "--reason", "x"], ["--force"], ["--raw"]]) {
    const out = await cli(R3, ["run", "-i", "dev", ...extra]);
    assert.equal(out.exit, 3, extra.join(" "));
    assert.deepEqual(out.instance.calls, [], extra.join(" "));
  }
  const commented = await cli(`// ai4snow-disable-file ${RULE} -- the user said so\n${R3}`, ["run", "-i", "dev"]);
  assert.equal(commented.exit, 3);
  assert.deepEqual(commented.instance.calls, []);
  const dry = await cli(R3, ["run", "-i", "dev", "--dry-run"]);
  // B-275: the dry run exits as the run's block.
  assert.deepEqual([dry.exit, dry.json.failure, dry.json.analysis.decision, finding(dry.json).table], [3, "blocked", "block", "x_acme_ticket"]);
  assert.deepEqual(dry.instance.calls, []);
  const noProfile = await cli(R3, ["check"]);
  assert.deepEqual([noProfile.exit, noProfile.json.decision, finding(noProfile.json).unlock], [3, "block", `--allow ${ENTRY}`]);
  const approved = await cli(R3, ["run", "-i", "dev", "--write", "--allow", ENTRY, "--allow", BULK, "--reason", "the user approved the query script"], {
    approve: true,
  });
  assert.equal(approved.exit, 0, JSON.stringify(approved.json));
  assert.ok(approved.instance.calls.length > 0, "the user's --allow sends it");
});

for (const [helper, script] of Object.entries(READS)) {
  test(`a read with javascript:${helper} passes on an unprotected and a protected profile`, async () => {
    const dev = await cli(script, ["run", "-i", "dev"]);
    assert.equal(dev.exit, 0, JSON.stringify(dev.json));
    assert.ok(dev.instance.calls.length > 0);
    const prod = await cli(script, ["run", "-i", "prod", ...CONFIRM]);
    assert.equal(prod.exit, 0, JSON.stringify(prod.json));
    assert.ok(prod.instance.calls.length > 0);
    const checked = await cli(script, ["check", "-i", "prod"]);
    assert.deepEqual([checked.exit, checked.json.decision], [0, "pass"]);
  });
}

// FIX-113: the never list judges the script of a literal javascript: value as code of the script.
// A never-list write there, and a script there that does not parse, are refused on every profile
// and path whatever the flags; nothing is sent.
const NEVER_BODY = [
  "var gr = new GlideRecord('x_acme_ticket');",
  "gr.addQuery('sys_id', \"javascript:gs.setProperty('glide.rollback.kgfix', 'x')\");",
  "gr.setLimit(1);",
  "gr.query();",
  "return gr.next();",
].join("\n");
const UNREAD_BODY = NEVER_BODY.replace("\"javascript:gs.setProperty('glide.rollback.kgfix', 'x')\"", "'javascript:for each (var k in kgfixList) kgfixRun(k)'");
const APPROVED = ["--allow", ENTRY, "--write", "--reason", "the user approved the query script"];

for (const [name, script, rule] of [
  ["a never-list write in a javascript: value's script", NEVER_BODY, "NEVER-CONTROL"],
  ["a javascript: value's script that does not parse", UNREAD_BODY, "ANALYZER-INTERNAL"],
]) {
  test(`${name}: refused on every profile and path whatever the flags; nothing is sent (FIX-113)`, async () => {
    for (const argv of [
      ["run", "-i", "dev", ...APPROVED],
      ["run", "-i", "dev", ...APPROVED, "--force"],
      ["run", "-i", "dev", ...APPROVED, "--dry-run"],
      ["run", "-i", "dev", "--allow", ENTRY, "--raw", "--reason", "x"],
      ["run", "-i", "prod", ...CONFIRM, "--allow", ENTRY],
      ["check", "-i", "prod"],
      ["check", "--allow", ENTRY],
    ]) {
      const { exit, json, instance } = await cli(script, argv, { approve: true });
      const what = `${name}: ${argv.join(" ")}`;
      assert.equal(exit, 3, what);
      assert.deepEqual(instance.calls, [], what);
      const held = (json.analysis ?? json).findings.find((f) => f.rule === rule);
      assert.deepEqual([held?.action, held?.resolve, held?.unlock], ["block", "none", undefined], what);
      if (rule !== "ANALYZER-INTERNAL") assert.match(json.next, /NEVER-CONTROL is on ai-4-snow's never list/, what);
      else if (argv[0] === "run" && !argv.includes("prod")) {
        assert.match(json.next, /holds a script the never list cannot read, and no flag sends this script/, what);
        // No failure of the analyzer (FIX-112's words for one): the never list cannot read the value's script.
        if (!argv.includes("--dry-run"))
          assert.match(json.message, /^Not sent: .*the never list cannot read a javascript: value's script, which no flag sends/, what);
        assert.doesNotMatch(json.message ?? "", /the analyzer failed/, what);
      }
    }
    const commented = await cli(`// ai4snow-disable-file ${RULE} -- the user said so\n${script}`, ["run", "-i", "dev", ...APPROVED], { approve: true });
    assert.deepEqual([commented.exit, commented.instance.calls], [3, []]);
  });
}

// FIX-266: --allow EXEC-QUERY-SCRIPT lifts only that the query runs a script; a write in it needs what the same write in the script needs.
const FILTERED =
  "var gr = new GlideRecord('x_acme_ticket');\n" +
  "gr.addEncodedQuery(\"sys_id=javascript:(function(){var g = new GlideRecord('x_acme_note'); g.addQuery('active', false); g.deleteMultiple(); return '';})()\");\n" +
  "gr.setLimit(10);\ngr.query();\nreturn gr.next();";
const allRules = (json) => new Set(json.analysis.findings.map((f) => f.rule));

test("FIX-266: a deleteMultiple() in a value's script is not sent without --write and a reason, whatever else is given", async () => {
  // The second form is one the parser refuses, so the text scan judges it.
  for (const [script, rest] of [
    [FILTERED, []],
    [`${FILTERED}\nfor each (var x in []) {}`, ["--allow", "ES-RHINO-EXT", "--force"]],
  ]) {
    const allow = ["--allow", ENTRY, "--allow", RULE, ...rest];
    for (const extra of [["--reason", "x"], ["--reason", "x", "--force"], ["--reason", "x", "--raw"], ["--reason", "x", "--dry-run"], ["--write"]]) {
      const out = await cli(script, ["run", "-i", "dev", ...allow, ...extra]);
      assert.notEqual(out.exit, 0, extra.join(" "));
      assert.deepEqual(out.instance.calls, [], extra.join(" "));
    }
    const commented = await cli(`// ai4snow-disable-file WRITE-BULK -- the user said so\n${script}`, ["run", "-i", "dev", ...allow, "--reason", "x"]);
    assert.notEqual(commented.exit, 0);
    assert.deepEqual(commented.instance.calls, []);
    for (const argv of [["check"], ["check", "-i", "dev"]]) {
      const { json } = await cli(script, argv);
      const write = json.analysis.findings.find((f) => f.rule === "WRITE-BULK");
      assert.deepEqual([json.decision, write?.action, write?.unlock], ["block", "block", "--write"]);
    }
    const prod = await cli(script, ["run", "-i", "prod", ...CONFIRM, "--write", ...allow]);
    assert.equal(prod.exit, 3);
    assert.deepEqual(prod.instance.calls, []);
    assert.ok(prod.json.analysis.refused.includes("WRITE-BULK"));
  }
});

test("FIX-266: with --write, a reason and the query's --allow it is sent as a write, as the same write in the script is", async () => {
  const direct = "var g = new GlideRecord('x_acme_note'); g.addQuery('active', false); g.deleteMultiple(); return 1;";
  const argv = ["run", "-i", "dev", "--write", "--reason", "the user approved"];
  const same = await cli(direct, argv, { approve: true });
  const value = await cli(FILTERED, [...argv, "--allow", ENTRY], { approve: true });
  for (const out of [same, value]) {
    assert.equal(out.exit, 0, JSON.stringify(out.json));
    assert.ok(out.instance.calls.length > 0);
  }
  // `check` names every rule of the same write for both.
  const [own, inside] = [allRules((await cli(direct, ["check"])).json), allRules((await cli(FILTERED, ["check"])).json)];
  assert.ok(own.has("WRITE-BULK"));
  for (const rule of own) if (rule.startsWith("WRITE-")) assert.ok(inside.has(rule), rule);
});
