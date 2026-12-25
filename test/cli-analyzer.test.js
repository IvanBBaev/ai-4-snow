import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readHistory } from "../build/history.js";
import { acquireLock } from "../build/lock.js";
import { dataDir, runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "./support/fake-fetch.mjs";
import { tempDir } from "./support/tmp.mjs";

const READ = "var ga = new GlideAggregate('incident');\nga.addAggregate('COUNT');\nga.query();\nreturn ga.next() ? Number(ga.getAggregate('COUNT')) : 0;";
const WRITE =
  "var gr = new GlideRecord('incident');\nif (gr.get('number', 'INC0000001')) {\n  gr.setValue('short_description', 'X');\n  gr.update();\n}\nreturn 1;";
const ES2015 = "let n = 1;\nreturn n;";
const SYNTAX = "var = 1;";
const PROPERTY = "gs.setProperty('glide.x', 'y');\nreturn 1;";

function setup(script, { protectedProd = false } = {}) {
  const env = testEnv();
  writeInstance(env, "dev");
  if (protectedProd) writeInstance(env, "prod", { protected: true });
  const file = path.join(tempDir("ai4snow-an-"), "q.js");
  writeFileSync(file, script);
  return { env, file };
}

/** A run; a write goes as the user approved its dry run (B-931). */
async function run(script, extra = [], options = {}) {
  const { env, file } = setup(script, options);
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const out = await runCli(["run", file, "-i", options.instance ?? "dev", ...extra], { env, fetchImpl: instance.fetchImpl, approve: true });
  return { ...out, instance, env };
}

test("a write without --write is blocked: exit 3, ran no, next, nothing sent, history records it", async () => {
  const { exit, json, instance, env } = await run(WRITE);
  assert.equal(exit, 3);
  assert.deepEqual([json.failure, json.ran, json.instance], ["blocked", "no", "dev"]);
  assert.deepEqual(instance.calls, []);
  const dml = json.analysis.findings.find((f) => f.rule === "WRITE-DML");
  assert.deepEqual([dml.action, dml.resolve, dml.unlock, dml.line], ["block", "approve", "--write", 4]);
  assert.equal(json.next, 'This script writes data or calls out. Show it to the user; only if they approve, rerun with --write --reason "<why>".');
  const [blocked] = readHistory("dev", dataDir(env));
  assert.deepEqual([blocked.status, blocked.decision, blocked.failure], ["blocked", "blocked", "blocked"]);
  assert.ok(blocked.blocked.analysis.findings.some((f) => f.rule === "WRITE-DML"));
});

test("--write without --reason exits 64 before anything is sent", async () => {
  const { exit, json, instance } = await run(WRITE, ["--write"]);
  assert.equal(exit, 64);
  assert.match(json.message, /--write needs --reason/);
  assert.deepEqual(instance.calls, []);
});

test("--allow FRAME-READ-STRICT exits 64 before anything is sent: no flag unlocks a story frame's read list (B-967)", async () => {
  const { exit, json, instance } = await run(READ, ["--allow", "FRAME-READ-STRICT"]);
  assert.equal(exit, 64);
  assert.match(json.message, /FRAME-READ-STRICT refuses a script in a story frame whatever the flags; no flag unlocks it/);
  assert.deepEqual(instance.calls, []);
  const file = path.join(tempDir("ai4snow-frame-"), "s.js");
  writeFileSync(file, READ);
  const checked = await runCli(["check", file, "--allow", "FRAME-READ-STRICT"], { env: testEnv() });
  assert.equal(checked.exit, 64);
  assert.match(checked.json.message, /no flag unlocks it/);
});

test("--write --reason sends with rollback recording on; --no-rollback is refused with it, before anything is sent (B-024)", async () => {
  const on = await run(WRITE, ["--write", "--reason", "user asked"]);
  assert.equal(on.exit, 0);
  assert.equal(on.instance.calls[2].body.get("record_for_rollback"), "on");
  const off = await run(WRITE, ["--write", "--reason", "user asked", "--no-rollback"]);
  assert.deepEqual([off.exit, off.json.failure], [64, "usage"]);
  assert.match(off.json.message, /^--no-rollback is refused with --write/);
  assert.deepEqual(off.instance.calls, []);
  // Without --write the write is blocked, and the analyzer still says that nothing records its rollback.
  const unflagged = await run(WRITE, ["--no-rollback"]);
  assert.equal(unflagged.exit, 3);
  assert.ok(unflagged.json.analysis.findings.some((f) => f.rule === "WRITE-NO-ROLLBACK" && f.action === "warn"));
});

test("a write method as a template's tag needs --write --reason: --allow EXEC-DYNAMIC-MEMBER alone never sends it (FIX-070)", async () => {
  const TAGGED = WRITE.replace("gr.update();", "gr.update`x`;");
  const allow = ["--force", "--allow", "EXEC-DYNAMIC-MEMBER", "--reason", "user asked"];
  const unapproved = await run(TAGGED, allow);
  assert.deepEqual([unapproved.exit, unapproved.json.failure, unapproved.json.ran], [3, "blocked", "no"]);
  assert.deepEqual(unapproved.instance.calls, []);
  const dml = unapproved.json.analysis.findings.find((f) => f.rule === "WRITE-DML");
  assert.deepEqual([dml?.action, dml?.unlock, dml?.line], ["block", "--write", 4]);
  const approved = await run(TAGGED, [...allow, "--write"]);
  assert.equal(approved.exit, 0);
  assert.equal(approved.instance.calls[2].body.get("record_for_rollback"), "on");
});

test("a write method run by .call, .apply, .bind or Reflect.apply needs --write --reason: --allow EXEC-DYNAMIC-MEMBER alone never sends it (FIX-106)", async () => {
  for (const form of ["gr.update.call(gr);", "gr.update.apply(gr, []);", "gr.update.bind(gr)();", "Reflect.apply(gr.update, gr, []);"]) {
    // Reflect is a form of EXEC-UNMODELED's class (FIX-152), which the user allows too.
    const allow = ["--force", "--allow", "EXEC-DYNAMIC-MEMBER", ...(form.startsWith("Reflect") ? ["--allow", "EXEC-UNMODELED"] : []), "--reason", "user asked"];
    const script = WRITE.replace("gr.update();", form);
    const unapproved = await run(script, allow);
    assert.deepEqual([unapproved.exit, unapproved.json.failure, unapproved.json.ran], [3, "blocked", "no"], form);
    assert.deepEqual(unapproved.instance.calls, [], form);
    const dml = unapproved.json.analysis.findings.find((f) => f.rule === "WRITE-DML");
    assert.deepEqual([dml?.action, dml?.unlock, dml?.line], ["block", "--write", 4], form);
    const approved = await run(script, [...allow, "--write"]);
    assert.equal(approved.exit, 0, form);
    assert.equal(approved.instance.calls[2].body.get("record_for_rollback"), "on", form);
  }
});

test("a secret read as a template's tag or by .call, .apply, .bind or Reflect.apply needs its call's --allow, and a protected instance refuses it (FIX-107)", async () => {
  const forms = ["gs.getProperty`K`", "gs.getProperty.call(gs, 'K')", "gs.getProperty.apply(gs, ['K'])", "gs.getProperty.bind(gs, 'K')()"];
  for (const form of ["gs.getProperty('K')", ...forms, "Reflect.apply(gs.getProperty, gs, ['K'])", "gs.getProperty`K${''}`"]) {
    const script = `return ${form.replace("K", "glide.smtp.password")};`;
    const allow = (...rules) => ["--force", ...rules.flatMap((rule) => ["--allow", rule]), "--reason", "user asked"];
    const unapproved = await run(script, allow("EXEC-DYNAMIC-MEMBER"));
    assert.deepEqual([unapproved.exit, unapproved.json.failure, unapproved.json.ran], [3, "blocked", "no"], form);
    assert.deepEqual(unapproved.instance.calls, [], form);
    assert.ok(
      unapproved.json.analysis.findings.some((f) => f.rule === "DATA-SECRET-PROPERTY" && f.action === "block"),
      form,
    );
    // Reflect is a form of EXEC-UNMODELED's class (FIX-152), which the user allows too.
    const rules = ["EXEC-DYNAMIC-MEMBER", "DATA-SECRET-PROPERTY", ...(form.startsWith("Reflect") ? ["EXEC-UNMODELED"] : [])];
    const approved = await run(script, allow(...rules));
    assert.equal(approved.exit, 0, form);
    const prod = await run(script, [...allow(...rules), "--allow-protected", "--ticket", "CHG1"], {
      protectedProd: true,
      instance: "prod",
    });
    assert.deepEqual([prod.json.failure, prod.json.ran, prod.instance.calls], ["protected", "no", []], form);
  }
  const plain = await run("return gs.getProperty`glide.servlet.uri`;", ["--force"]);
  assert.equal(plain.exit, 0);
});

test("fixable findings block with a fix instruction; --force sends them, never a syntax error", async () => {
  const es = await run(ES2015);
  assert.equal(es.exit, 3);
  assert.equal(es.json.next, "Fix the 1 finding(s) with resolve=fix and run again.");
  assert.equal(es.json.analysis.findings[0].rule, "ES-LEVEL");
  const forced = await run(ES2015, ["--force"]);
  assert.equal(forced.exit, 0);
  assert.deepEqual(forced.json.analysis.forced, ["ES-LEVEL"]);
  const syntax = await run(SYNTAX, ["--force"]);
  assert.equal(syntax.exit, 3);
  assert.deepEqual(syntax.instance.calls, []);
});

test("an aggregate on a field read with one next() is blocked until setGroup(false); --force sends it (B-278)", async () => {
  const NEWEST =
    "var ga = new GlideAggregate('incident');\nga.addAggregate('MAX', 'opened_at');\nga.query();\nreturn ga.next() ? ga.getAggregate('MAX', 'opened_at') : null;";
  const blocked = await run(NEWEST);
  assert.deepEqual([blocked.exit, blocked.json.failure, blocked.json.ran], [3, "blocked", "no"]);
  assert.deepEqual(blocked.instance.calls, []);
  const finding = blocked.json.analysis.findings.find((f) => f.rule === "CORR-AGG-IMPLICIT-GROUP");
  assert.deepEqual([finding.action, finding.resolve, finding.line, finding.fix], ["block", "fix", 2, "Add ga.setGroup(false); before ga.query()."]);
  assert.equal(blocked.json.next, "Fix the 1 finding(s) with resolve=fix and run again.");
  assert.equal((await run(NEWEST.replace("ga.query();", "ga.setGroup(false);\nga.query();"))).exit, 0);
  const forced = await run(NEWEST, ["--force"]);
  assert.deepEqual([forced.exit, forced.json.analysis.forced], [0, ["CORR-AGG-IMPLICIT-GROUP"]]);
});

test("a COUNT ordered by a field and read with one next() is blocked until setGroup(false), by run, --dry-run and check, and on a protected instance (B-031)", async () => {
  const TOTAL =
    "var ga = new GlideAggregate('incident');\nga.addAggregate('COUNT');\nga.orderBy('state');\nga.query();\nreturn ga.next() ? Number(ga.getAggregate('COUNT')) : 0;";
  for (const [argv, options] of [[[]], [["--dry-run"]], [[], { protectedProd: true, instance: "prod" }]]) {
    const blocked = await run(TOTAL, argv, options);
    assert.deepEqual([blocked.exit, blocked.json.failure, blocked.instance.calls], [3, "blocked", []], JSON.stringify([argv, options]));
    const finding = blocked.json.analysis.findings.find((f) => f.rule === "CORR-AGG-IMPLICIT-GROUP");
    assert.deepEqual(
      [finding.action, finding.resolve, finding.line, finding.fix],
      ["block", "fix", 3, "Add ga.setGroup(false); before ga.query(), or do not order ga."],
    );
    assert.match(
      finding.message,
      /ga\.orderBy\('state'\) without ga\.setGroup\(false\) also groups the rows by state, so the one ga\.next\(\) reads the first group only/,
    );
  }
  const checked = await runCli(["check", "-"], { stdin: TOTAL });
  assert.deepEqual([checked.exit, checked.json.decision], [3, "block"]);
  assert.equal((await run(TOTAL.replace("ga.query();", "ga.setGroup(false);\nga.query();"))).exit, 0);
  assert.equal((await run(TOTAL.replace("ga.orderBy('state');\n", ""))).exit, 0);
  assert.equal((await run(TOTAL.replace("return ga.next() ?", "var o = [];\nwhile (ga.next()) o.push(ga.getAggregate('COUNT'));\nreturn o; //"))).exit, 0);
  const forced = await run(TOTAL, ["--force"]);
  assert.deepEqual([forced.exit, forced.json.analysis.forced], [0, ["CORR-AGG-IMPLICIT-GROUP"]]);
});

test("a MAX read beside the group it is ordered by is blocked; groupBy() or setGroup(false) sends it (B-031)", async () => {
  const PER_STATE =
    "var ga = new GlideAggregate('incident');\nga.addAggregate('MAX', 'opened_at');\nga.orderBy('state');\nga.query();\nreturn ga.next() ? [ga.getValue('state'), ga.getAggregate('MAX', 'opened_at')] : null;";
  const blocked = await run(PER_STATE);
  const finding = blocked.json.analysis.findings.find((f) => f.rule === "CORR-AGG-IMPLICIT-GROUP");
  assert.deepEqual(
    [blocked.exit, finding?.line, finding?.fix],
    [3, 2, "Add ga.groupBy('state'); before ga.query() for that group's MAX, or ga.setGroup(false); for every matching row's."],
  );
  for (const fix of ["ga.groupBy('state');", "ga.setGroup(false);"])
    assert.equal((await run(PER_STATE.replace("ga.query();", `${fix}\nga.query();`))).exit, 0, fix);
});

test("tier X needs --allow <RULE>; --write does not unlock it", async () => {
  const plain = await run(PROPERTY);
  assert.equal(plain.exit, 3);
  const finding = plain.json.analysis.findings.find((f) => f.rule === "WRITE-PROPERTY");
  assert.equal(finding.unlock, "--allow WRITE-PROPERTY");
  assert.match(plain.json.next, /rerun with --allow WRITE-PROPERTY --reason "<why>"/);
  assert.equal((await run(PROPERTY, ["--write", "--reason", "x"])).exit, 3);
  const allowed = await run(PROPERTY, ["--allow", "WRITE-PROPERTY", "--reason", "user approved the property change"]);
  assert.equal(allowed.exit, 0, JSON.stringify(allowed.json));
  assert.equal((await run(PROPERTY, ["--allow", "NO-SUCH-RULE", "--reason", "x"])).exit, 64);
});

test("on a protected instance, tier X is refused even with the confirmation and --allow", async () => {
  const { exit, json, instance } = await run(PROPERTY, ["--allow-protected", "--allow", "WRITE-PROPERTY", "--reason", "x", "--ticket", "CHG1"], {
    protectedProd: true,
    instance: "prod",
  });
  assert.equal(exit, 3);
  assert.deepEqual([json.failure, json.needsUserConfirmation, json.ran], ["protected", false, "no"]);
  assert.deepEqual(json.analysis.refused, ["WRITE-PROPERTY"]);
  assert.match(json.next, /^WRITE-PROPERTY never run on a protected instance: it is read-only, and no flag unlocks that\./);
  assert.ok(!JSON.stringify(json).includes("allow-protected"));
  assert.deepEqual(instance.calls, []);
});

test("a plain read is sent without an analysis block", async () => {
  const { exit, json } = await run(READ);
  assert.equal(exit, 0);
  assert.ok(!("analysis" in json));
});

test("check needs no instance profiles: pass is exit 0, block is exit 3, usage is 64", async () => {
  const env = testEnv();
  const file = (text) => {
    const f = path.join(tempDir("ai4snow-check-"), "s.js");
    writeFileSync(f, text);
    return f;
  };
  const read = await runCli(["check", file(READ)], { env });
  assert.equal(read.exit, 0);
  assert.deepEqual([read.json.decision, read.json.mode], ["pass", "read"]);
  assert.match(read.json.scriptHash, /^[0-9a-f]{64}$/);
  const write = await runCli(["check", file(WRITE)], { env });
  assert.equal(write.exit, 3);
  assert.deepEqual([write.json.decision, write.json.mode, write.json.ok], ["block", "write", false]);
  const approved = await runCli(["check", file(WRITE), "--write", "--reason", "x"], { env });
  assert.equal(approved.exit, 0);
  assert.ok(
    approved.json.analysis.findings.some((f) => f.rule === "WRITE-DML" && f.action === "info"),
    "check shows info findings",
  );
  assert.equal((await runCli(["check", file(WRITE), "--write"], { env })).exit, 64);
  const piped = await runCli(["check", "-"], { env, stdin: ES2015 });
  assert.equal(piped.exit, 3);
});

/** A script in the working folder's .ai4snow/ folder, the only scripts whose lines findings show (OD-37). */
function scratch(text, name = "s.js") {
  const work = tempDir("ai4snow-work-");
  mkdirSync(path.join(work, ".ai4snow"));
  writeFileSync(path.join(work, ".ai4snow", name), text);
  return { cwd: () => work, file: `.ai4snow/${name}`, write: (next) => writeFileSync(path.join(work, ".ai4snow", name), next) };
}

test("check shows findings with secrets masked: a SN_PASSWORD=… line, a suppression's reason (B-251)", async () => {
  const env = testEnv();
  const secret = "Pw-4711 with spaces;and,punctuation!";
  const { cwd, file, write } = scratch(`var n = 1;\nSN_PASSWORD=${secret}\n`);
  const out = await runCli(["check", file], { env, cwd });
  assert.equal(out.exit, 3, out.stdout);
  const syntax = out.json.analysis.findings.find((f) => f.rule === "ES-SYNTAX");
  assert.deepEqual([syntax.line, syntax.snippet], [2, "SN_PASSWORD=[REDACTED:secret]"]);
  assert.ok(!out.stdout.includes("Pw-4711") && !out.stdout.includes("punctuation"), out.stdout);
  write(`var n = 1;\n// ai4snow-disable-next-line ES-LEVEL -- token=${secret}\nlet m = 2;\nreturn m;\n`);
  const suppressed = await runCli(["check", file], { env, cwd });
  assert.deepEqual(suppressed.json.analysis.suppressed, [{ rule: "ES-LEVEL", line: 3, reason: "token=[REDACTED:secret]" }]);
  // A password that parses as a name: its undeclared-name finding names the marker, not the password.
  const named = await runCli(["check", "-"], { env, stdin: "var n = 1;\nSN_PASSWORD=hunter2x;\nreturn n;\n" });
  const undeclared = named.json.analysis.findings.find((f) => f.rule === "CORR-UNDEFINED-VAR");
  assert.match(undeclared.message, /^\[REDACTED:secret\] is not declared/);
  assert.ok(!named.stdout.includes("hunter2x"), named.stdout);
  // An edit that would copy a secret value (ES-LEVEL rewrites a template literal) is dropped, in
  // check, the dry run and a blocked run alike; the finding stays.
  write("var password = `Hunter2-zz`;\nreturn password;\n");
  writeInstance(env, "dev");
  for (const argv of [
    ["check", file],
    ["run", file, "-i", "dev", "--dry-run"],
    ["run", file, "-i", "dev"],
  ]) {
    const instance = fakeFetch({});
    const out = await runCli(argv, { env, cwd, fetchImpl: instance.fetchImpl });
    const level = out.json.analysis.findings.find((f) => f.rule === "ES-LEVEL");
    assert.ok(level && level.snippet && level.edits === undefined, `${argv.join(" ")}: ${out.stdout}`);
    // (The dry run's `wrapped` is the script itself, shown for approval.)
    assert.ok(!JSON.stringify(out.json.analysis).includes("Hunter2"), out.stdout);
    assert.deepEqual(instance.calls, []);
  }
  // An edit over several lines (a REST body as a template literal), with the value on its key's
  // line or on the next one.
  for (const body of ['{\n  "client_id": "abc",\n  "client_secret": "S3cr3t-xyz"\n}', '{"client_secret":\n  "S3cr3t-xyz"}']) {
    write(`var body = \`${body}\`;\nreturn body;\n`);
    const out = await runCli(["check", file], { env, cwd });
    const level = out.json.analysis.findings.find((f) => f.rule === "ES-LEVEL");
    assert.ok(level && level.edits === undefined, out.stdout);
    assert.ok(!out.stdout.includes("S3cr3t"), out.stdout);
  }
  for (const text of ["var n = `x`;\nreturn n;\n", "var n = `a\n  b`;\nreturn n;\n"]) {
    write(text);
    const plain = await runCli(["check", file], { env, cwd });
    assert.ok(plain.json.analysis.findings.find((f) => f.rule === "ES-LEVEL").edits.length > 0, `other edits stay: ${text}`);
  }
  // A call after a secret-named variable is script code: the message keeps its names.
  write("var token = gs.getProperty('x_acme.api.token');\nreturn token;\n");
  const code = await runCli(["check", file], { env, cwd });
  const property = code.json.analysis.findings.find((f) => f.rule === "DATA-SECRET-PROPERTY");
  assert.deepEqual([property.snippet, property.message.slice(0, 34)], ["var token = [REDACTED:secret]", "gs.getProperty('x_acme.api.token')"]);
});

test("findings quote a script only for a file in the working folder's .ai4snow/: any other file and stdin get them without its text (OD-37)", async () => {
  const env = testEnv();
  writeInstance(env, "dev");
  const text = "var n = `x`;\n// ai4snow-disable-next-line ES-LEVEL -- engine is ES2021 here\nlet m = 2;\nreturn n + mm;\n";
  const { cwd, file } = scratch(text);
  const elsewhere = path.join(cwd(), "q.js");
  writeFileSync(elsewhere, text);
  const other = scratch(text);
  const level = (json) => json.analysis.findings.find((f) => f.rule === "ES-LEVEL" && f.line === 1);
  const typo = (json) => json.analysis.findings.find((f) => f.rule === "CORR-UNDEFINED-VAR");
  for (const argv of [
    ["check", file],
    ["check", path.join(cwd(), file)],
    ["run", file, "-i", "dev", "--dry-run"],
    ["run", file, "-i", "dev", "--no-history"],
  ]) {
    const { json } = await runCli(argv, { env, cwd, fetchImpl: fakeFetch({}).fetchImpl });
    assert.deepEqual([level(json).snippet, level(json).edits.length > 0, typo(json).suggestions], ["var n = `x`;", true, ["m"]], argv.join(" "));
    assert.deepEqual(json.analysis.suppressed, [{ rule: "ES-LEVEL", line: 3, reason: "engine is ES2021 here" }], argv.join(" "));
  }
  for (const [argv, stdin] of [
    [["check", elsewhere]],
    [["check", "q.js"]],
    [["check", path.join(other.cwd(), other.file)]],
    [["check", "-"], text],
    [["run", elsewhere, "-i", "dev", "--dry-run"]],
    [["run", "-", "-i", "dev", "--no-history"], text],
  ]) {
    const out = await runCli(argv, { env, cwd, fetchImpl: fakeFetch({}).fetchImpl, ...(stdin ? { stdin } : {}) });
    const finding = level(out.json);
    assert.deepEqual(
      [finding.rule, finding.line, finding.column, typeof finding.message, typeof finding.fix, finding.snippet, finding.edits],
      ["ES-LEVEL", 1, 9, "string", "string", undefined, undefined],
      `${argv.join(" ")}: ${out.stdout}`,
    );
    assert.deepEqual([typo(out.json).line, typo(out.json).suggestions], [4, undefined], argv.join(" "));
    assert.deepEqual(out.json.analysis.suppressed, [{ rule: "ES-LEVEL", line: 3 }], argv.join(" "));
    assert.ok(!/`x`|ES2021 here/.test(JSON.stringify(out.json.analysis)), `${argv.join(" ")}: ${out.stdout}`);
  }
});

test("a full scan of a huge table is refused (exit 3) until --allow-heavy; --force does not send it", async () => {
  const AUDIT = "var gr = new GlideRecord('sys_audit');\ngr.addQuery('fieldname', 'state');\ngr.setLimit(10);\ngr.query();\nreturn gr.next();";
  for (const extra of [[], ["--force"]]) {
    const { exit, json, instance } = await run(AUDIT, extra);
    assert.equal(exit, 3);
    assert.deepEqual([json.failure, json.ran], ["blocked", "no"]);
    assert.deepEqual(instance.calls, []);
    const huge = json.analysis.findings.find((f) => f.rule === "PERF-HUGE-TABLE");
    assert.deepEqual([huge.action, huge.resolve, huge.unlock], ["block", "fix", "--allow-heavy"]);
  }
  const allowed = await run(AUDIT, ["--allow-heavy"]);
  assert.equal(allowed.exit, 0);
  assert.equal(allowed.json.analysis.findings.find((f) => f.rule === "PERF-HUGE-TABLE").action, "warn");
});

// FIX-006: RETRO-7ba8d03's findings 1, 4 and 5; each blocks and --force sends none of them.
test("PERF-HUGE-TABLE judges each query on its own and every table it can take; a script that does not parse is scanned for it; --force sends none", async () => {
  const WINDOW = "addQuery('sys_created_on', '>=', gs.hoursAgoStart(1))";
  for (const [script, confidence] of [
    [`var gr = new GlideRecord('syslog');\ngr.${WINDOW};\ngr.query();\ngr = new GlideRecord('syslog');\ngr.query();\nreturn gr.next();`, undefined],
    [`var gr = new GlideRecord('sysevent');\ngr.query();\ngr.${WINDOW};\nreturn gr.next();`, "medium"],
    [`var gr = new GlideRecord('ecc_queue');\nif (A4S.params.recent) gr.${WINDOW};\ngr.query();\nreturn gr.next();`, "medium"],
    ["var gr = new GlideRecord('syslog');\ngr.addEncodedQuery('level=2^ORDERBYsys_created_on' + A4S.params.more);\ngr.query();\nreturn gr.next();", "medium"],
    ["var n = 0;\n['incident', 'syslog'].forEach(function (t) {\n  var gr = new GlideRecord(t);\n  gr.query();\n  n++;\n});\nreturn n;", undefined],
    ["function scan(t) {\n  var gr = new GlideRecord(t);\n  gr.query();\n  return gr.next();\n}\nreturn scan('sys_email');", undefined],
    ["var q = new GlideQuery('incident');\nq = new GlideQuery('syslog');\nreturn q.where('level', 2).select('message').toArray(10);", undefined],
    ["return GlideQuery.parse('sysevent', 'state=ready').select('name').toArray(10);", undefined],
    ["var gr = new GlideRecord('syslog');\nreturn gr.get('source', 'x');", undefined],
    ["for each (var k in [1]) {}\nvar gr = new GlideRecord('syslog');\ngr.query();\nreturn gr.next();", "medium"],
    [
      "for each (var k in [1]) {}\nvar gr = new GlideRecord('syslog');\ngr.orderByDesc('sys_created_on');\ngr.setLimit(10);\ngr.query();\nreturn gr.next();",
      "medium",
    ],
  ]) {
    const { exit, json, instance } = await run(script, ["--force"]);
    assert.deepEqual([exit, json.failure, json.ran], [3, "blocked", "no"], script);
    assert.deepEqual(instance.calls, [], "nothing is sent");
    const huge = json.analysis.findings.find((f) => f.rule === "PERF-HUGE-TABLE");
    assert.deepEqual([huge?.action, huge?.resolve, huge?.unlock, huge?.confidence], ["block", "fix", "--allow-heavy", confidence], script);
    assert.ok(!json.analysis.forced?.includes("PERF-HUGE-TABLE"), script);
  }
});

// FIX-128 (OD-75 E15-Q3): a time window needs a lower bound on sys_created_on in every alternative.
test("a bound that keeps the older rows, or bounds joined by OR with one that has no lower bound, is refused on every path; --allow-heavy sends it, which a protected profile refuses (FIX-128)", async () => {
  const OLDER = "var gr = new GlideRecord('syslog');\ngr.addQuery('sys_created_on', '<', gs.daysAgoStart(30));\ngr.query();\nreturn gr.next();";
  const UNION =
    "var gr = new GlideRecord('syslog');\ngr.addEncodedQuery('sys_created_on>=2026-01-01^ORsys_created_on<2026-01-01');\ngr.query();\nreturn gr.next();";
  const SCAN = "for each (var k in [1]) {}\n";
  const COMMENT = "// ai4snow-disable-file PERF-HUGE-TABLE -- the user said the table is small\n";
  const APPROVED = ["--force", "--write", "--reason", "approved write"];
  const CONFIRMED = ["--allow-protected", "--reason", "the user confirmed", "--ticket", "CHG0000001"];
  const env = testEnv();
  writeInstance(env, "dev");
  writeInstance(env, "prod", { protected: true });
  const dir = tempDir("ai4snow-an-bounds-");
  let files = 0;
  // One file per call: the attempt guard counts blocked runs per file.
  const cli = async (script, [command, ...argv]) => {
    const file = path.join(dir, `q${files++}.js`);
    writeFileSync(file, script);
    const instance = fakeFetch(scriptsBackground(scriptResult(1)));
    return { ...(await runCli([command, file, ...argv], { env, fetchImpl: instance.fetchImpl, approve: true })), instance };
  };
  const huge = (json) => (json.analysis?.findings ?? json.findings ?? []).find((f) => f.rule === "PERF-HUGE-TABLE");
  for (const [script, neighbour] of [
    [OLDER, OLDER.replace("gr.query();", "gr.addQuery('sys_created_on', '>=', gs.daysAgoStart(60));\ngr.query();")],
    [UNION, UNION.replace("<2026-01-01'", "<2026-01-01^sys_created_on>=2025-01-01'")],
    [SCAN + OLDER, SCAN + OLDER.replace("gr.query();", "gr.addQuery('sys_created_on', '>=', gs.daysAgoStart(60));\ngr.query();")],
  ]) {
    const scan = script.startsWith(SCAN);
    const sent = scan ? APPROVED : [];
    for (const [name, text, argv] of [
      ["run", script, ["run", "-i", "dev"]],
      ["run --force", script, ["run", "-i", "dev", "--force"]],
      ["run --raw", script, ["run", "-i", "dev", "--raw"]],
      ["run --force --write", script, ["run", "-i", "dev", ...APPROVED]],
      ["a suppression comment", COMMENT + script, ["run", "-i", "dev", ...sent]],
      ["the dry run", script, ["run", "-i", "dev", "--dry-run", ...sent]],
      ["check", script, ["check", ...sent]],
      ["a confirmed run on a protected profile", script, ["run", "-i", "prod", ...CONFIRMED]],
    ]) {
      const { exit, json, instance } = await cli(text, argv);
      assert.equal(exit, 3, `${name}: ${script}`);
      if (argv[0] === "check") assert.equal(json.decision, "block", name);
      else assert.equal(json.ran ?? "no", "no", name);
      assert.deepEqual([huge(json)?.action, huge(json)?.resolve], ["block", "fix"], `${name}: ${script}`);
      assert.deepEqual(instance.calls, [], `${name}: nothing is sent`);
      if (argv.includes("prod")) assert.deepEqual([huge(json).unlock, /allow-heavy/.test(huge(json).fix)], [undefined, false], name);
      else assert.match(huge(json).fix, /read them in slices, each with a lower bound, .* rerun with --allow-heavy\.$/, name);
    }
    const heavy = await cli(script, ["run", "-i", "dev", "--allow-heavy", ...sent]);
    assert.deepEqual([heavy.exit, huge(heavy.json)?.action], [0, "warn"], script);
    const refused = await cli(script, ["run", "-i", "prod", ...CONFIRMED, "--allow-heavy"]);
    assert.deepEqual([refused.exit, refused.json.failure, refused.instance.calls], [64, "usage", []], script);
    const bounded = await cli(neighbour, ["run", "-i", "dev", ...sent]);
    assert.deepEqual([bounded.exit, huge(bounded.json)], [0, undefined], neighbour);
  }
});

test("attempt guard: attempt counts per file, repeat on an identical script, STOP after 3, reset by a pass", async () => {
  const { env, file } = setup(WRITE);
  const go = async () => {
    const instance = fakeFetch(scriptsBackground(scriptResult(1)));
    return { ...(await runCli(["run", file, "-i", "dev", "--no-history"], { env, fetchImpl: instance.fetchImpl })), instance };
  };
  const first = await go();
  assert.equal(first.exit, 3);
  assert.equal(first.json.attempt, 1);
  assert.equal(first.json.repeat, undefined);
  const second = await go();
  assert.deepEqual([second.json.attempt, second.json.repeat, second.json.stopRetrying], [2, true, undefined]);
  assert.match(second.json.next, /^The script is unchanged since the last blocked attempt\. /);
  writeFileSync(file, `${WRITE}\n// edited`);
  const third = await go();
  assert.deepEqual([third.json.attempt, third.json.repeat, third.json.stopRetrying], [3, undefined, true]);
  assert.equal(
    third.json.next,
    "STOP: the analyzer blocked 3 attempts in a row (rules: WRITE-DML). Do not retry; report the findings to the user and ask how to proceed.",
  );
  assert.deepEqual(third.instance.calls, []);
  writeFileSync(file, READ);
  assert.equal((await go()).exit, 0);
  writeFileSync(file, WRITE);
  assert.equal((await go()).json.attempt, 1, "a pass resets the counter");
});

test("attempt guard: a lock that nobody can take, or that another command holds, does not cost the agent its STOP (FIX-046)", async () => {
  const { env, file } = setup(WRITE);
  const go = async () => (await runCli(["run", file, "-i", "dev", "--no-history"], { env, fetchImpl: fakeFetch(() => assert.fail("sent")).fetchImpl })).json;
  const lock = path.join(dataDir(env), "state", "attempts.json.lock");
  // A folder at the lock's name: the count still grows, without the lock.
  mkdirSync(lock, { recursive: true });
  assert.deepEqual([(await go()).attempt, (await go()).attempt], [1, 2]);
  rmSync(lock, { recursive: true });
  const holder = acquireLock(lock);
  try {
    const third = await go();
    assert.deepEqual([third.attempt, third.repeat, third.stopRetrying], [3, true, true]);
    assert.match(third.next, /^STOP: the analyzer blocked 3 attempts in a row/);
  } finally {
    holder.release();
  }
  assert.equal((await go()).attempt, 3, "the attempt under the held lock was not saved");
});

test("blocked history entries carry the attempt and the applied suppressions", async () => {
  const { env, file } = setup("// ai4snow-disable-next-line ES-LEVEL -- ES2021 engine\nlet n = 1;\n" + WRITE);
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const { exit, json } = await runCli(["run", file, "-i", "dev"], { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 3);
  // The file is outside .ai4snow/: the output names the suppression without its reason (OD-37).
  assert.deepEqual(json.analysis.suppressed, [{ rule: "ES-LEVEL", line: 2 }]);
  const [blocked] = readHistory("dev", dataDir(env));
  const entry = blocked.blocked ?? blocked;
  assert.equal(JSON.stringify(entry).includes('"attempt":1'), true);
  assert.equal(JSON.stringify(entry).includes('"suppressions":[{"rule":"ES-LEVEL"'), true);
});

test("the A4S write helpers count as writes on their record; A4S.count is a read", async () => {
  const insert = await run("var gr = A4S.table('incident');\ngr.initialize();\nreturn A4S.mustInsert(gr);");
  assert.equal(insert.exit, 3);
  const dml = insert.json.analysis.findings.find((f) => f.rule === "WRITE-DML");
  assert.deepEqual([dml.line, dml.unlock], [3, "--write"]);
  const role = await run("var gr = A4S.table('sys_user_has_role');\ngr.get('x');\nA4S.mustUpdate(gr);\nreturn 1;");
  assert.ok(role.json.analysis.findings.some((f) => f.rule === "WRITE-SECURITY-TABLE"));
  const count = await run("return A4S.count('incident', 'active=true');");
  assert.equal(count.exit, 0, JSON.stringify(count.json));
});

// B-253: A4S.count(table, query) is the wrapper's new GlideAggregate(table) + addEncodedQuery(query).
test("A4S.count('sys_audit') is blocked like new GlideAggregate('sys_audit'): PERF-HUGE-TABLE, nothing sent", async () => {
  const { createRuntime, scriptsPageAnswer } = await import("../eval/fake-glide/index.mjs");
  const runtime = createRuntime();
  const env = testEnv();
  writeInstance(env, "dev");
  const dir = tempDir("ai4snow-an-count-");
  // One file per script: the attempt guard counts blocked runs per file.
  const judge = async (name, script) => {
    const file = path.join(dir, `${name}.js`);
    writeFileSync(file, script);
    return runCli(["run", file, "-i", "dev", "--no-history"], { env, fetchImpl: fakeFetch(scriptsBackground(scriptsPageAnswer(runtime))).fetchImpl });
  };
  const aggregate = await judge(
    "aggregate",
    "var ga = new GlideAggregate('sys_audit');\nga.addAggregate('COUNT');\nga.query();\nreturn ga.next() ? Number(ga.getAggregate('COUNT')) : 0;",
  );
  const expected = aggregate.json.analysis.findings.find((f) => f.rule === "PERF-HUGE-TABLE");
  assert.deepEqual([aggregate.exit, expected.action, expected.resolve, expected.unlock], [3, "block", "fix", "--allow-heavy"]);
  for (const [name, script] of [
    ["audit", "return A4S.count('sys_audit');"],
    ["syslog", "return A4S.count('syslog', 'messageLIKEerror');"],
  ]) {
    const { exit, json } = await judge(name, script);
    assert.deepEqual([exit, json.failure, json.next], [3, "blocked", aggregate.json.next], script);
    const huge = json.analysis.findings.find((f) => f.rule === "PERF-HUGE-TABLE");
    assert.deepEqual([huge.action, huge.resolve, huge.unlock, huge.line], [expected.action, expected.resolve, expected.unlock, 1]);
    assert.match(huge.message, /^A4S\.count\(\) reads sys(_audit|log), a rotated or huge table/);
    assert.match(huge.fix, /^Add a time window to the query, e\.g\. sys_created_on>=javascript:gs\.hoursAgoStart\(1\)/);
  }
  assert.equal(runtime.runs.length, 0, "nothing was sent");
});

test("--file passes a local file as A4S.params.<name>, intact, the script whole", async () => {
  const { env, file } = setup("var d = A4S.params.data;\nreturn d;");
  const data = path.join(path.dirname(file), "data.csv");
  const content = "name,note\n\"a\",'x' */ \u2028 \u0436\u00e9\n";
  writeFileSync(data, `\ufeff${content.replace(/\n/g, "\r\n")}`);
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const { exit, json } = await runCli(["run", file, "-i", "dev", "--file", `data=${data}`], { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 0, JSON.stringify(json));
  const posted = instance.calls.find((c) => c.key === "POST sys.scripts.do").body.get("script");
  const literal = /\((\{"nonce".*?\}), function \(s\) \{ return eval\(s\); \}\)/.exec(posted.split("\n")[0]);
  assert.deepEqual([JSON.parse(literal[1]).params.data, JSON.parse(literal[1]).body], [content, "var d = A4S.params.data;\nreturn d;"]);
  const [started] = readHistory("dev", dataDir(env));
  assert.deepEqual(
    started.started.flags.files.map((f) => f.name),
    ["data"],
  );
  for (const bad of [
    ["--file", "data"],
    ["--file", `1x=${data}`],
    ["--file", `data=${data}`, "--file", `data=${data}`],
    ["--file", `data=${data}`, "--raw"],
  ]) {
    assert.equal((await runCli(["run", file, "-i", "dev", ...bad], { env, fetchImpl: instance.fetchImpl })).exit, 64, bad.join(" "));
  }
});

// B-227 (the retroactive review of B-613): the wrapper's internals and its write helpers.
const INSERT = "var gr = new GlideRecord('incident');\ngr.initialize();\ngr.setValue('short_description', 'x');\n";

test("a script that names the wrapper's internals, reaches them through Rhino's __parent__, __proto__ or caller, or changes its print path, is blocked on every profile; no --force, comment or flag sends it", async () => {
  for (const script of [
    `${INSERT}return __a4s.api.mustInsert(gr);`,
    "__a4s.emit('T', { truncated: true, chars: 1, shape: 'object {}' });\nreturn 1;",
    "__a4s.meta = function () { return { build: 'forged', instanceId: 'x' }; };\nreturn 1;",
    "// ai4snow-disable-file META-WRAPPER-INTERNAL -- the user said so\nreturn typeof __ai4snowResult;",
    "for each (var k in [1]) {}\n__a4s.emit('R', 42);",
    "var e = A4S.table.__parent__.emit;\ne('R', 42);\n(function () {}).__parent__.__parent__.__a4s.emit = function () {};\nthrow new Error('x');",
    "var k = '__par' + 'ent__';\nreturn typeof A4S.count[k];",
    "function f() { return arguments.callee.caller; }\nreturn f();",
    "var o = {};\no.__proto__ = A4S;\nreturn 1;",
    "// ai4snow-disable-file META-WRAPPER-INTERNAL -- the user said so\nreturn typeof A4S.table.__parent__;",
    "for each (var k in [1]) {}\nvar e = A4S.table.__parent__.emit;\ne('R', 42);",
    "for each (var k in [1]) {}\nreturn typeof A4S.table['__proto__'];",
    "Object.prototype.toJSON = function () { return this.capture ? { build: 'FAKE-build' } : this; };\nreturn 1;",
    'JSON.stringify = function () { return \'{"build":"FAKE-build"}\'; };\nreturn 1;',
    "gs.print = function () {};\nreturn 1;",
    "Object.defineProperty(Array.prototype, 'toJSON', { value: function () { return []; } });\nreturn 1;",
    "for each (var k in [1]) {}\nObject.prototype.toJSON = function () { return 1; };\nreturn 1;",
  ]) {
    const flags = ["--force", "--write", "--reason", "user asked", "--allow", "EXEC-DYNAMIC-MEMBER"];
    const { exit, json, instance } = await run(script, flags);
    assert.equal(exit, 3, script);
    assert.equal(json.failure, "blocked");
    const internal = json.analysis.findings.find((f) => f.rule === "META-WRAPPER-INTERNAL");
    assert.deepEqual([internal?.action, internal?.resolve], ["block", "fix"], script);
    assert.ok(!json.analysis.forced?.includes("META-WRAPPER-INTERNAL"));
    assert.deepEqual(instance.calls, [], "nothing is sent");
  }
});

test("a member read by a computed name the analyzer cannot resolve, from a function, arguments or this, is blocked on every path and profile; no --force, comment or flag sends it (FIX-041)", async () => {
  const JOINED = "['__par', 'ent__'].join('')";
  const literal = /Use a literal name/;
  for (const [script, fix] of [
    [`var n = ${JOINED};\nreturn typeof (function () {})[n];`, literal],
    ["var n = '__par';\nn += 'ent__';\nreturn typeof (function () {})[n];", literal],
    ["var n = String.fromCharCode(95, 95, 112, 97, 114, 101, 110, 116, 95, 95);\nreturn typeof (function () {})[n];", literal],
    ["function f() {\n  return arguments[['cal', 'ler'].join('')];\n}\nreturn typeof f();", literal],
    [`// ai4snow-disable-file META-WRAPPER-INTERNAL -- the user said so\nreturn typeof A4S.table[${JOINED}];`, literal],
    [`for each (var k in [1]) {}\nvar n = ${JOINED};\nreturn typeof (function () {})[n];`, /Fix the syntax .* or use a literal name/],
  ]) {
    const inspect = (json, where) => {
      const internal = json.analysis.findings.find((f) => f.rule === "META-WRAPPER-INTERNAL");
      assert.deepEqual([json.analysis.decision, internal?.action, internal?.resolve], ["block", "block", "fix"], `${where}: ${script}`);
      assert.match(internal.fix, fix, where);
      assert.ok(!json.analysis.forced?.includes("META-WRAPPER-INTERNAL"), where);
    };
    const flags = ["--force", "--write", "--reason", "user asked", "--allow", "EXEC-DYNAMIC-MEMBER"];
    const sent = await run(script, flags);
    assert.deepEqual([sent.exit, sent.json.failure], [3, "blocked"], script);
    inspect(sent.json, "run");
    assert.deepEqual(sent.instance.calls, [], "nothing is sent");
    const dry = await run(script, ["--dry-run", ...flags]);
    inspect(dry.json, "run --dry-run");
    assert.deepEqual(dry.instance.calls, []);
    const prod = await run(script, ["--allow-protected", "--reason", "x", "--ticket", "CHG1", "--force"], { protectedProd: true, instance: "prod" });
    assert.equal(prod.exit, 3, script);
    inspect(prod.json, "protected run");
    assert.deepEqual(prod.instance.calls, []);
    const checked = await runCli(["check", "-", "--force"], { env: testEnv(), stdin: script });
    assert.equal(checked.exit, 3, script);
    inspect(checked.json, "check");
  }
});

test("the wrapper's write helpers taken without a call, through an alias or destructured count as writes", async () => {
  // Destructuring is ES2015: in the es5 global scope it also gets ES-LEVEL, which only --force lowers.
  // `taken`: the record a helper taken without a call gets is not followed (B-036).
  for (const [script, extra, taken] of [
    [`${INSERT}var f = A4S.mustInsert;\nf(gr);\nreturn 1;`, [], true],
    [`${INSERT}var h = A4S;\nh.mustInsert(gr);\nreturn 1;`, [], false],
    [`${INSERT}A4S.mustInsert.call(null, gr);\nreturn 1;`, [], true],
    [`${INSERT}A4S.mustInsert.apply(null, [gr]);\nreturn 1;`, [], true],
    [`${INSERT}var { mustInsert } = A4S;\nmustInsert(gr);\nreturn 1;`, ["--force"], true],
  ]) {
    const blocked = await run(script, extra);
    assert.deepEqual([blocked.exit, blocked.json.failure, blocked.json.analysis.decision], [3, "blocked", "block"], script);
    assert.ok(
      blocked.json.analysis.findings.some((f) => f.rule === "WRITE-DML" && f.action === "block"),
      script,
    );
    assert.equal(
      blocked.json.analysis.findings.some((f) => f.rule === "WRITE-UNRESOLVED-TABLE" && f.action === "block"),
      taken,
      script,
    );
    assert.deepEqual(blocked.instance.calls, []);
    // Once the user approves the write (and the dynamic member), the run is a write: rollback is
    // recorded. A helper taken without a call may run on any record, so the run's parameters name no
    // table of it, and no allow sends it (FIX-159).
    const allow = ["EXEC-DYNAMIC-MEMBER", ...(taken ? ["WRITE-UNRESOLVED-TABLE"] : [])].flatMap((rule) => ["--allow", rule]);
    const sent = await run(script, [...extra, "--write", "--reason", "user asked", ...allow]);
    if (taken) {
      assert.deepEqual([sent.exit, sent.json.failure, sent.instance.calls], [3, "blocked", []], script);
      const held = sent.json.analysis.findings.find((f) => f.rule === "WRITE-UNRESOLVED-TABLE");
      assert.deepEqual([held.action, held.resolve, held.unlock], ["block", "none", undefined], script);
      continue;
    }
    assert.equal(sent.exit, 0, sent.stdout);
    assert.equal(sent.instance.calls[2].body.get("record_for_rollback"), "on");
  }
});

// OD-31 (B-287): ai4snow.policy is reserved for the instance owner.
const POLICY_WRITES = {
  setProperty: "gs.setProperty('ai4snow.policy', 'x');\nreturn 1;",
  "upper case, joined literals": "gs.setProperty('AI4SNOW.' + 'POLICY', 'x');\nreturn 1;",
  "sys_properties update": "var p = new GlideRecord('sys_properties');\np.get('name', 'ai4snow.policy');\np.value = 'x';\np.update();\nreturn 1;",
};
// B-019: WRITE-POLICY-PROPERTY is the never list's first row, so `--allow WRITE-POLICY-PROPERTY`
// is a usage error (exit 64); the last combination allows the other rules the script triggers.
const OTHERS = ["--allow", "WRITE-PROPERTY", "--allow", "WRITE-SECURITY-TABLE"];
const POLICY_FLAGS = [[], ["--write", "--reason", "x"], ["--force"], ["--write", "--reason", "x", "--force", ...OTHERS]];

for (const [name, script] of Object.entries(POLICY_WRITES)) {
  test(`a write of ai4snow.policy (${name}) is refused with every flag combination and sends nothing`, async () => {
    for (const flags of POLICY_FLAGS) {
      const { exit, json, instance } = await run(script, flags);
      assert.equal(exit, 3, flags.join(" "));
      assert.deepEqual([json.failure, json.ran], ["blocked", "no"]);
      assert.deepEqual(instance.calls, []);
      const finding = json.analysis.findings.find((f) => f.rule === "WRITE-POLICY-PROPERTY");
      assert.deepEqual([finding.action, finding.resolve, finding.unlock, finding.never], ["block", "none", undefined, true]);
      assert.match(json.next, /instance owner sets it, in the instance/);
      assert.ok(!json.next.includes("--allow"));
    }
    const allowed = await run(script, ["--write", "--reason", "x", "--allow", "WRITE-POLICY-PROPERTY", ...OTHERS]);
    assert.deepEqual([allowed.exit, allowed.json.failure], [64, "usage"]);
    assert.match(allowed.json.message, /--allow WRITE-POLICY-PROPERTY: WRITE-POLICY-PROPERTY is on the never list; no flag unlocks it/);
    assert.deepEqual(allowed.instance.calls, []);
  });
}

test("a property written under a name the analyzer cannot resolve is refused, also with --allow WRITE-PROPERTY (FIX-048)", async () => {
  const script = "var name = gs.getProperty('x_acme.n');\ngs.setProperty(name, 'x');\nreturn 1;";
  const refused = await run(script, ["--allow", "WRITE-PROPERTY", "--reason", "x"]);
  assert.deepEqual([refused.exit, refused.json.failure, refused.json.ran], [3, "blocked", "no"]);
  assert.deepEqual(refused.instance.calls, []);
  assert.ok(refused.json.analysis.findings.some((f) => f.rule === "WRITE-POLICY-PROPERTY" && f.never === true));
  const named = await run(script.replace("gs.getProperty('x_acme.n')", "'x_acme.n'"), ["--allow", "WRITE-PROPERTY", "--reason", "x"]);
  assert.equal(named.exit, 0, named.stdout);
  assert.ok(!named.json.analysis.findings.some((f) => f.rule === "WRITE-POLICY-PROPERTY"));
});
