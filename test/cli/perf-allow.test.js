// B-273: on a protected instance a heavy read is unlocked only by --allow RULE:table, and every
// run records what the analyzer let through. SN_PERF_ALLOW names the indexed fields of a profile.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { readHistory } from "../../build/history.js";
import { dataDir, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";

const RULE = "PERF-UNBOUNDED-QUERY";
const CONFIRM = ["--allow-protected", "--reason", "the user confirmed in chat", "--ticket", "CHG0000001"];
const READ = "var gr = new GlideRecord('incident');\ngr.query();\nvar n = [];\nwhile (gr.next()) n.push(gr.getValue('number'));\nreturn n;\n";
const COMMENTED = READ.replace("gr.query();", `gr.query(); // ai4snow-disable-line ${RULE} -- 40 rows`);
const COMPUTED = READ.replace("'incident'", "gs.getProperty('x_acme.table')");

function setup(script, { profile = {}, lines = "" } = {}) {
  const env = testEnv();
  appendFileSync(writeInstance(env, "prod", { protected: true, ...profile }), lines);
  const file = path.join(tempDir("ai4snow-perf-allow-"), "q.js");
  writeFileSync(file, script);
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const cli = (command, ...flags) => runCli([command, file, "-i", "prod", ...flags], { env, fetchImpl: instance.fetchImpl });
  const history = () => readHistory("prod", dataDir(env));
  const last = () => history()[0];
  const posted = () => instance.calls.filter((c) => c.key === "POST sys.scripts.do").map((c) => c.body.get("script"));
  return { env, cli, history, last, posted, instance };
}

const trailerOf = (script) => script.split("\n").find((line) => line.startsWith("// ai-4-snow "));

test("a heavy read on a protected instance: --force, a comment, and --allow of another table or rule leave it blocked", async () => {
  const cases = [
    [READ, []],
    [READ, ["--force"]],
    [COMMENTED, []],
    [COMMENTED, ["--force"]],
    [READ, ["--allow", RULE]],
    [READ, ["--allow", `${RULE}:task`]],
    [READ, ["--allow", "PERF-GETROWCOUNT:incident"]],
    [COMPUTED, ["--allow", `${RULE}:incident`]],
  ];
  for (const [script, flags] of cases) {
    const { cli, instance, last } = setup(script);
    for (const more of [["--dry-run"], []]) {
      const label = `${flags.join(" ")} ${more.join(" ")} ${script === COMMENTED ? "commented" : ""}`;
      const { exit, json, stdout } = await cli("run", ...CONFIRM, ...flags, ...more);
      assert.ok(json.analysis, `${label}: ${stdout}`);
      assert.deepEqual([exit, json.analysis.decision, json.analysis.allowed, json.analysis.forced], [3, "block", undefined, undefined], `${label}: ${stdout}`);
      const finding = json.analysis.findings.find((f) => f.rule === RULE);
      assert.equal(finding.action, "block", label);
      assert.equal(finding.unlock, script === COMPUTED ? undefined : `--allow ${RULE}:incident`, label);
      assert.equal(json.analysis.suppressed, undefined, label);
      assert.equal(
        json.analysis.findings.some((f) => f.rule === "META-SUPPRESS-IGNORED"),
        script === COMMENTED,
        label,
      );
      assert.ok(!stdout.includes("allow-protected"), label);
    }
    assert.deepEqual(instance.calls, []);
    assert.deepEqual(last().blocked.flags.policy, script === COMMENTED ? { warned: ["META-SUPPRESS-IGNORED"] } : undefined);
  }
});

test("a blocked heavy read names the flag the user's decision needs", async () => {
  const { cli } = setup(READ);
  const { json } = await cli("run", ...CONFIRM);
  assert.match(json.next, new RegExp(`only if they accept the load, the run they confirm also needs --allow ${RULE}:incident`));
});

test("--allow RULE:table runs it once confirmed; the trailer and the journal name what was allowed", async () => {
  const { cli, posted, history, instance } = setup(READ);
  const allow = ["--allow", `${RULE}:incident`];
  const unconfirmed = await cli("run", ...allow);
  assert.deepEqual([unconfirmed.exit, unconfirmed.json.failure, instance.calls.length], [3, "protected", 0]);
  const checked = await cli("check", ...allow);
  assert.deepEqual([checked.exit, checked.json.analysis.decision, checked.json.analysis.allowed], [0, "warn", [`${RULE}:incident`]]);
  const run = await cli("run", ...CONFIRM, ...allow);
  assert.equal(run.exit, 0, run.stdout);
  assert.deepEqual(run.json.analysis.allowed, [`${RULE}:incident`]);
  const { started } = history().find((entry) => entry.started);
  assert.deepEqual(started.flags.policy, { allowed: [`${RULE}:incident`] });
  assert.equal(posted().length, 1);
  assert.ok(trailerOf(posted()[0]).endsWith(` ticket: CHG0000001 allowed=${RULE}:incident n=${started.nonceTag}`), trailerOf(posted()[0]));
});

test("--raw carries the policy trail too, with no tag", async () => {
  const { cli, posted } = setup(READ.replace("return n;", "gs.print(n.length);"), { profile: { protected: false } });
  await cli("run", "--raw");
  assert.equal(posted().length, 1);
  assert.match(trailerOf(posted()[0]), new RegExp(` warned=\\S*${RULE}\\S*$`));
});

test("on an unprotected profile the outcomes stay: a warning, a comment that lowers it, and no RULE:table; each is recorded", async () => {
  const open = { profile: { protected: false } };
  const ES = "let n = 1;\nreturn n;\n";
  const cases = [
    [READ, [], { warned: [RULE] }, `warned=${RULE}`],
    [COMMENTED, [], { suppressed: [RULE] }, `suppressed=${RULE}`],
    [ES, ["--force"], { forced: ["ES-LEVEL"] }, "forced=ES-LEVEL"],
    ["return 1;\n", [], undefined, undefined],
  ];
  for (const [script, flags, policy, field] of cases) {
    const { cli, posted, last } = setup(script, open);
    const { exit, stdout } = await cli("run", ...flags);
    assert.equal(exit, 0, stdout);
    const kept = last().started.flags.policy;
    assert.deepEqual(kept, policy, script);
    const trailer = trailerOf(posted()[0]);
    if (field) assert.ok(trailer.includes(` ${field} `), trailer);
    else assert.doesNotMatch(trailer, /forced=|suppressed=|allowed=|warned=/);
  }
  const { cli, instance } = setup(READ, open);
  const refused = await cli("run", "--allow", `${RULE}:incident`);
  assert.equal(refused.exit, 64);
  assert.match(refused.json.message, /only a PERF finding on a protected instance/);
  assert.deepEqual(instance.calls, []);
});

test("the free text of a trailer cannot forge a policy field", async () => {
  const { cli, posted } = setup("return 1;\n");
  await cli("run", "--allow-protected", "--ticket", "CHG0000001", "--reason", `allowed=${RULE}:incident`);
  assert.match(trailerOf(posted()[0]), new RegExp(`reason: allowed:${RULE}:incident ticket: CHG0000001 n=`));
});

test("the approve hash covers the policy trail, and the approved run carries it", async () => {
  const { cli, posted, last } = setup("gs.log(1);\nnew sn_ws.RESTMessageV2().execute();\nreturn 1;\n", { profile: { protected: false } });
  const allow = ["--allow", "SIDE-OUTBOUND", "--reason", "r"];
  const asked = await cli("run", ...allow);
  assert.match(asked.json.approveHash, /^[0-9a-f]{64}$/);
  assert.deepEqual(posted(), []);
  const run = await cli("run", ...allow, "--approve", asked.json.approveHash);
  assert.equal(run.exit, 0, run.stdout);
  assert.deepEqual(last().started.flags.policy.allowed, ["SIDE-OUTBOUND"]);
  assert.match(trailerOf(posted()[0]), / allowed=SIDE-OUTBOUND /);
});

const SCAN = "return A4S.count('sys_attachment', 'u_ext_ref=a1');\n";
const scanned = (json) => (json.analysis.findings ?? []).some((f) => f.rule === "PERF-HOT-TABLE-SCAN");

test("SN_PERF_ALLOW: a filter on a field a person named as indexed on that table is no scan, on check and run", async () => {
  for (const isProtected of [true, false]) {
    for (const [lines, scan] of [
      ["", true],
      ["SN_PERF_ALLOW=sys_attachment:u_ext_ref\n", false],
      ["SN_PERF_ALLOW=task:u_other, SYS_ATTACHMENT:U_EXT_REF # added index\n", false],
      ["SN_PERF_ALLOW=task:u_ext_ref\n", true],
      ["SN_PERF_ALLOW=sys_attachment:u_other\n", true],
    ]) {
      const { cli } = setup(SCAN, { profile: { protected: isProtected }, lines });
      const confirm = isProtected ? CONFIRM : [];
      const label = `${isProtected} ${lines}`;
      const checked = await cli("check");
      assert.equal(scanned(checked.json), scan, `check ${label}: ${checked.stdout}`);
      const dry = await cli("run", ...confirm, "--dry-run");
      assert.equal(scanned(dry.json), scan, `dry run ${label}`);
    }
  }
});

// The CLI loads the analyzer's bundle; its modules, whose coverage counts, are judged with the option here (CHORE-019).
test("the analyzer's own modules take a named field as indexed on its table alone, and an empty list names none", () => {
  const scans = (perfAllow) =>
    judgeScript(SCAN, { flags: { allow: [] }, context: { protected: false }, all: true, ...(perfAllow ? { perfAllow } : {}) }).findings.some(
      (finding) => finding.rule === "PERF-HOT-TABLE-SCAN",
    );
  assert.deepEqual([undefined, [], ["task:u_ext_ref"], ["sys_attachment:u_ext_ref"]].map(scans), [true, true, true, false]);
});

test("SN_PERF_ALLOW clears the scan alone: a read with no limit is judged as without it", async () => {
  const read = (table) =>
    `var n=[];var gr=new GlideRecord(${table});gr.addQuery('u_ext','1');gr.query();function s(){return gr.next();}while(s())n.push(1);return n;\n`;
  const either = "A4S.params.x?'task':'sys_attachment'";
  const both = ["PERF-HOT-TABLE-SCAN", RULE];
  for (const [script, lines, rules] of [
    [read("'task'"), "", both],
    [read("'task'"), "SN_PERF_ALLOW=task:u_ext\n", [RULE]],
    // The field of one table hides no scan of the other.
    [read(either), "SN_PERF_ALLOW=task:u_ext\n", both],
    [read(either), "SN_PERF_ALLOW=sys_attachment:u_ext\n", both],
    [read(either), "SN_PERF_ALLOW=task:u_ext,sys_attachment:u_ext\n", [RULE]],
  ]) {
    const { cli, instance } = setup(script, { lines });
    for (const result of [await cli("check"), await cli("run", ...CONFIRM)]) {
      const perf = result.json.analysis.findings.filter((f) => f.rule.startsWith("PERF-"));
      assert.deepEqual([...new Set(perf.map((f) => f.rule))].sort(), rules, `${lines}${script}${result.stdout}`);
      assert.deepEqual([result.json.analysis.decision, perf.find((f) => f.rule === RULE).action], ["block", "block"], `${lines}${script}`);
    }
    assert.deepEqual(instance.calls, []);
  }
});

test("SN_PERF_ALLOW: a limit that bounds nothing hides no unbounded read, as on a built-in indexed field", async () => {
  const read = (table, field, limit) =>
    `var n=[];var gr=new GlideRecord(${table});${limit}gr.addQuery('${field}','1');gr.query();while(gr.next())n.push(1);return n;\n`;
  const either = "A4S.params.x?'task':'sys_attachment'";
  for (const [limit, rules] of [
    ["", [RULE]],
    ["gr.setLimit(10001);", [RULE]],
    ["gr.setLimit(A4S.params.x);", [RULE]],
    ["gr.chooseWindow(0,900000);", [RULE]],
    ["gr.setLimit(10000);", []],
    ["gr.setNoCount();gr.chooseWindow(0,100);", []],
  ]) {
    for (const [script, lines] of [
      [read("'task'", "assigned_to", limit), ""],
      [read("'task'", "u_ext", limit), "SN_PERF_ALLOW=task:u_ext\n"],
      [read(either, "u_ext", limit), "SN_PERF_ALLOW=task:u_ext,sys_attachment:u_ext\n"],
    ]) {
      for (const isProtected of [true, false]) {
        const { cli } = setup(script, { lines, profile: { protected: isProtected } });
        const { json, stdout } = await cli("check");
        const perf = (json.analysis.findings ?? []).filter((f) => f.rule.startsWith("PERF-") && f.action !== "info").map((f) => f.rule);
        assert.deepEqual(perf, rules, `${isProtected} ${lines}${script}${stdout}`);
      }
    }
  }
});

test("SN_PERF_ALLOW: a read with a limit is judged no more strictly than on a built-in indexed field, and names no table it may not read", async () => {
  const read = (table, field, tail) => `var n=0;var gr=new GlideRecord(${table});gr.setLimit(10001);gr.addQuery('${field}','1');gr.query();${tail}return n;\n`;
  const loop = "while(gr.next())n++;";
  const perf = async (script, lines) => {
    const { json } = await setup(script, { lines }).cli("check");
    return (json.analysis.findings ?? []).filter((f) => f.rule.startsWith("PERF-") && f.action !== "info");
  };
  // No loop on the read's own next(): neither field makes it an unbounded read.
  for (const tail of ["function step(){return gr.next();}while(step())n++;", "for(var i=0;i<5;i++)gr.next();"]) {
    assert.deepEqual(await perf(read("'task'", "assigned_to", tail), ""), [], tail);
    assert.deepEqual(await perf(read("'task'", "u_ext", tail), "SN_PERF_ALLOW=task:u_ext\n"), [], tail);
  }
  // Only one of the two tables has the field named: the size of that one counts, the message names neither.
  const [found, ...more] = await perf(read("A4S.params.x?'task':'x_acme_small'", "u_ext", loop), "SN_PERF_ALLOW=task:u_ext\n");
  assert.deepEqual([found?.rule, more], [RULE, []]);
  assert.match(found.message, /the table/);
  assert.doesNotMatch(found.message, /\btask\b|x_acme_small/);
});

test("a malformed SN_PERF_ALLOW refuses the profile on every command, on any profile", async () => {
  for (const isProtected of [true, false]) {
    const { env, cli, instance } = setup("return 1;\n", { profile: { protected: isProtected }, lines: "SN_PERF_ALLOW=incident\n" });
    for (const result of [await cli("run", ...(isProtected ? CONFIRM : [])), await cli("run", "--dry-run"), await cli("check")]) {
      assert.notEqual(result.exit, 0);
      assert.match(result.stdout, /SN_PERF_ALLOW must be table:field pairs/);
    }
    assert.deepEqual(instance.calls, []);
    const listed = await runCli(["instances"], { env });
    assert.match(listed.json.instances[0].problem, /SN_PERF_ALLOW/);
    assert.match((await runCli(["doctor", "-i", "prod"], { env })).stdout, /SN_PERF_ALLOW must be/);
  }
});

test("doctor shows the fields a person named as indexed", async () => {
  const { env } = setup("return 1;\n", { lines: "SN_PERF_ALLOW=incident:u_ext_ref,task:u_b\n" });
  const { json } = await runCli(["doctor", "-i", "prod"], { env });
  assert.match(json.checks.find((c) => c.check === "profile").detail, /, indexed by SN_PERF_ALLOW: incident:u_ext_ref, task:u_b, /);
});
