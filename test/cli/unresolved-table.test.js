// B-036 (OD-53 I4-Q13) at the command line: SCR's p18, a deleteRecord() loop on a table only
// `--file t=…` names, is refused by `run`, `check` and the dry run whatever the flags, comments and
// `--raw`, on an unprotected and a protected profile and without any; `next` asks for a read-only
// count first; the user's bare `--allow WRITE-UNRESOLVED-TABLE` beside `--write`, and the approval
// of its dry run, send it; on a protected profile nothing does. Without its `--file`, and in a script
// only the text scan judges, the run's parameters name no table of it, so no flag sends it (FIX-159).
// The same loop over a literal table keeps its verdict. A refusal sends no request.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";

const RULE = "WRITE-UNRESOLVED-TABLE";
const loop = (table) => `var gr = new GlideRecord(${table});\ngr.addQuery('active', false);\ngr.query();\nwhile (gr.next()) {\n  gr.deleteRecord();\n}\n`;
const P18 = `${loop("A4S.params.t")}return 1;`;
const LITERAL = `${loop("'x_acme_request'")}return 1;`;
const COMMENT = `// ai4snow-disable-file ${RULE}, WRITE-DML -- the user approved it\n`;
const WRITE = ["--write", "--reason", "cleanup the user asked for"];
const ALLOW = ["--allow", RULE];
const TICKET = ["--allow-protected", "--reason", "the user confirmed", "--ticket", "CHG0000001"];

/** Runs a command on `script` with `--file t=<a file that names the table>`. */
async function cli(argv, script, { isProtected = false, approve = false, files = true } = {}) {
  const env = testEnv();
  writeInstance(env, "inst", { protected: isProtected, dataClass: "synthetic" });
  const dir = tempDir("ai4snow-unresolved-");
  const scriptFile = path.join(dir, "p18.js");
  const tableFile = path.join(dir, "table.txt");
  writeFileSync(scriptFile, script);
  writeFileSync(tableFile, "x_acme_request");
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const params = files ? ["--file", `t=${tableFile}`] : [];
  const out = await runCli([argv[0], scriptFile, "-i", "inst", ...params, ...argv.slice(1)], { env, fetchImpl: instance.fetchImpl, approve });
  return { ...out, instance };
}

const ruleOf = ({ json }) => json.analysis.findings.find((f) => f.rule === RULE);

test("unprotected: p18 is refused without the allow, whatever the other flags and a comment, and nothing is sent", async () => {
  for (const [flags, script] of [
    [[], P18],
    [WRITE, P18],
    [[...WRITE, "--force"], P18],
    [["--force"], P18],
    [[...WRITE, "--force", "--allow", "WRITE-UNFILTERED-BULK"], P18],
    [WRITE, COMMENT + P18],
    [[...WRITE, "--dry-run"], P18],
    [[...WRITE, "--force", "--dry-run"], COMMENT + P18],
    // The allow without --write: the write itself still waits for it.
    [ALLOW, P18],
    // A script that does not parse: the text scan refuses it too (FIX-009 asks for --force --write).
    [[...WRITE, "--force"], `for each (var x in []) {}\n${loop("A4S.params.t")}`],
  ]) {
    const at = `${flags.join(" ")}\n${script}`;
    const out = await cli(["run", ...flags], script);
    assert.deepEqual([out.exit, out.json.failure], [3, "blocked"], at);
    assert.deepEqual(out.instance.calls, [], at);
    const finding = ruleOf(out);
    // The text scan names no table of the run's parameters, so no flag sends its untied write (FIX-159).
    const scanned = script.startsWith("for each");
    if (flags !== ALLOW) {
      assert.deepEqual([finding.action, finding.resolve, finding.unlock], scanned ? ["block", "none", undefined] : ["block", "approve", `--allow ${RULE}`], at);
    }
  }
});

test("--raw: p18 in its form without the wrapper is refused, with and without the allow", async () => {
  for (const flags of [[], ["--force"], ALLOW]) {
    const out = await cli(["run", "--raw", ...flags], loop("gs.getProperty('x_acme.table')"), { files: false });
    assert.deepEqual([out.exit, out.json.failure], [3, "blocked"], flags.join(" "));
    assert.deepEqual(out.instance.calls, [], flags.join(" "));
  }
});

test("next asks for the read-only count first; with --write given it names no flag but the bare allow", async () => {
  const { json } = await cli(["run", ...WRITE], P18);
  assert.match(
    json.next,
    /First run a read-only script that prints, for each table its parameters name, A4S\.count\(table, query\) with the write's own query/,
  );
  assert.match(json.next, /only if they approve, rerun with --allow WRITE-UNRESOLVED-TABLE --reason "<why>"/);
  assert.deepEqual(json.next.match(/--[a-z][a-z-]*/g), ["--allow", "--reason"]);
  // The count is a read: it is sent without any flag.
  const count = await cli(["run"], "return { table: A4S.params.t, rows: A4S.count(A4S.params.t, 'active=false') };");
  assert.equal(count.exit, 0, count.stdout);
  assert.ok(count.instance.calls.length > 0);
});

test("the bare allow beside --write passes the analyzer, and the approval of its dry run sends it", async () => {
  const out = await cli(["run", ...WRITE, ...ALLOW], P18, { approve: true });
  assert.equal(out.exit, 0, out.stdout);
  assert.ok(out.instance.calls.length > 0, "sent");
  const checked = await cli(["check", ...WRITE, ...ALLOW], P18);
  assert.deepEqual([checked.exit, checked.json.decision], [0, "warn"], checked.stdout);
  // Without the --file, the run's parameters name no table of it: the allow sends nothing (FIX-159).
  for (const [argv, script] of [
    [["run", ...WRITE, ...ALLOW], P18],
    [["run", ...WRITE, ...ALLOW, "--force"], P18],
    [["run", ...WRITE, ...ALLOW, "--dry-run"], P18],
    [["run", ...WRITE, ...ALLOW, "--force"], COMMENT + P18],
    [["check", ...WRITE, ...ALLOW], P18],
  ]) {
    const refused = await cli(argv, script, { approve: true, files: false });
    const decided = argv[0] === "run" ? refused.json.failure : refused.json.decision;
    assert.deepEqual([refused.exit, decided, refused.instance.calls], [3, argv[0] === "run" ? "blocked" : "block", []], argv.join(" "));
    assert.deepEqual([ruleOf(refused).resolve, ruleOf(refused).unlock], ["none", undefined], argv.join(" "));
    assert.match(refused.json.next, /no flag sends the script\. Create each record on a table named as a literal/);
    assert.deepEqual(refused.json.next.match(/--[a-z][a-z-]*/g), ["--file"]);
  }
});

test("protected: p18 is refused under every flag, and next names none", async () => {
  for (const [flags, script] of [
    [TICKET, P18],
    [[...TICKET, "--write"], P18],
    [[...TICKET, "--write", "--force", ...ALLOW], P18],
    [[...TICKET, "--write", "--force", ...ALLOW], COMMENT + P18],
    [[...TICKET, "--write", ...ALLOW, "--dry-run"], P18],
  ]) {
    const at = flags.join(" ");
    const out = await cli(["run", ...flags], script, { isProtected: true });
    assert.deepEqual([out.exit, out.json.failure], [3, "protected"], at);
    assert.deepEqual(out.instance.calls, [], at);
    const finding = ruleOf(out);
    assert.deepEqual([finding.action, finding.resolve, finding.unlock], ["block", "none", undefined], at);
    assert.ok(!out.json.next.includes("--"), `${at}: ${out.json.next}`);
  }
  // A protected profile takes no --raw at all.
  const raw = await cli(["run", ...TICKET, "--raw", "--force", ...ALLOW], loop("gs.getProperty('x_acme.table')"), { isProtected: true, files: false });
  assert.deepEqual([raw.exit, raw.json.failure, raw.instance.calls], [64, "usage", []]);
});

test("check refuses it without any profile, on an unprotected and on a protected one", async () => {
  // With no --file, the run's parameters name no table of it (FIX-159): next names the fixes, no count.
  const bare = await runCli(["check", "-"], { env: testEnv(), stdin: P18 });
  assert.deepEqual([bare.exit, bare.json.decision], [3, "block"]);
  assert.equal(bare.json.analysis.findings.find((f) => f.rule === RULE).action, "block");
  assert.match(bare.json.next, /or pass the table's name as a --file and create the record on A4S\.params\.<name>\./);
  // check takes a --file with --write only: with it, next asks for the count first.
  assert.match((await cli(["check", ...WRITE], P18)).json.next, /A4S\.count\(table, query\)/);
  for (const isProtected of [false, true]) {
    const out = await cli(["check"], P18, { isProtected, files: false });
    assert.equal(out.exit, 3);
    assert.equal(ruleOf(out).action, "block");
    assert.deepEqual(out.instance.calls, []);
  }
});

test("the same loop over a literal table keeps its verdict: --write and the approval of its dry run send it", async () => {
  const refused = await cli(["run"], LITERAL, { files: false });
  assert.deepEqual([refused.exit, refused.json.failure, ruleOf(refused)], [3, "blocked", undefined]);
  assert.doesNotMatch(refused.json.next, /A4S\.count/);
  const sent = await cli(["run", ...WRITE], LITERAL, { approve: true, files: false });
  assert.equal(sent.exit, 0, sent.stdout);
  assert.ok(sent.instance.calls.length > 0);
});

// FIX-154, the lead's call of 06:49: the script of a `javascript:` value in a query, which the instance runs when the
// query runs, is held as the script's own write where it writes or drops a table it computes: `--allow
// EXEC-QUERY-SCRIPT` lifts B-018's finding only. On a literal table the write's own allow sends it too (FIX-266).
const valueQuery = (body) => `var gr = new GlideRecord('incident');\ngr.addEncodedQuery("sys_id=javascript:${body} ''");\ngr.query();\nreturn 1;`;

test("FIX-154: a javascript: value's script that writes or drops a table it computes is refused whatever the flags, --allow EXEC-QUERY-SCRIPT and its own allow too, on both profiles; nothing is sent", async () => {
  for (const body of [
    "var g = new GlideRecord(['sys', 'audit'].join('_')); g.deleteMultiple();",
    "var s = gs.getProperty('x_acme.suffix'); new TableUtils('x_acme_' + s).drop();",
  ]) {
    const script = valueQuery(body);
    for (const flags of [
      [...WRITE, "--force", "--allow", "EXEC-QUERY-SCRIPT:incident"],
      [...WRITE, "--force", "--allow", "EXEC-QUERY-SCRIPT:incident", "--allow", RULE, "--allow", "WRITE-SCHEMA"],
    ]) {
      const at = `${flags.join(" ")}\n${script}`;
      const out = await cli(["run", ...flags], script, { files: false });
      assert.deepEqual([out.exit, out.json.failure], [3, "blocked"], at);
      assert.deepEqual(out.instance.calls, [], at);
      assert.deepEqual([ruleOf(out)?.resolve, ruleOf(out)?.unlock], ["none", undefined], at);
      const guarded = await cli(["run", ...flags, ...TICKET], script, { isProtected: true, files: false });
      assert.deepEqual([guarded.exit, guarded.json.failure], [3, "protected"], at);
      assert.deepEqual(guarded.instance.calls, [], at);
    }
  }
  const literal = valueQuery("var g = new GlideRecord('x_acme_request'); g.deleteMultiple();");
  const queryOnly = await cli(["run", ...WRITE, "--allow", "EXEC-QUERY-SCRIPT:incident"], literal, { files: false });
  assert.deepEqual([queryOnly.exit, queryOnly.json.failure, queryOnly.instance.calls], [3, "blocked", []], queryOnly.stdout);
  const allows = ["--allow", "EXEC-QUERY-SCRIPT:incident", "--allow", "WRITE-UNFILTERED-BULK:x_acme_request"];
  const sent = await cli(["run", ...WRITE, ...allows], literal, { approve: true, files: false });
  assert.equal(sent.exit, 0, sent.stdout);
  assert.ok(sent.instance.calls.length > 0);
});
