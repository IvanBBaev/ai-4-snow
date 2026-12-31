import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { MAX_UNUSED_NOTICES } from "../../build/analyzer/suppress.js";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";

const FLAGS = { write: false, allow: [], force: false, allowProtected: false };
const judge = (script, flags = {}) => judgeScript(script, { flags: { ...FLAGS, ...flags }, context: { protected: false }, includeInfo: true, all: true });
const rules = (verdict) => verdict.findings.map((f) => `${f.rule}:${f.action}`);

test("next-line, line and file suppressions lower a suppressible rule and are reported", () => {
  for (const script of [
    "// ai4snow-disable-next-line ES-LEVEL -- engine is ES2021 on this instance\nlet n = 1;\nreturn n;",
    "let n = 1; // ai4snow-disable-line ES-LEVEL -- engine is ES2021 on this instance\nreturn n;",
    "/* ai4snow-disable-file ES-LEVEL -- engine is ES2021 on this instance */\nlet n = 1;\nreturn n;",
  ]) {
    const verdict = judge(script);
    assert.equal(verdict.decision, "pass", script);
    assert.deepEqual(verdict.suppressed, [{ rule: "ES-LEVEL", line: script.startsWith("let") ? 1 : 2, reason: "engine is ES2021 on this instance" }]);
  }
});

test("a suppression without a reason is not applied and warns", () => {
  const verdict = judge("// ai4snow-disable-next-line ES-LEVEL\nlet n = 1;\nreturn n;");
  assert.equal(verdict.decision, "block");
  assert.ok(rules(verdict).includes("META-SUPPRESS-NO-REASON:warn"));
  assert.deepEqual(verdict.suppressed, []);
});

test("tier W/X rules and ES-SYNTAX are never suppressed by a comment; the flag is named instead", () => {
  const write = judge(
    "var gr = new GlideRecord('incident');\ngr.get('x');\n// ai4snow-disable-next-line WRITE-DML -- the user said so\ngr.update();\nreturn 1;",
  );
  assert.equal(write.decision, "block");
  const ignored = write.findings.find((f) => f.rule === "META-SUPPRESS-IGNORED");
  assert.match(ignored.fix, /--write/);
  const outbound = judge("// ai4snow-disable-next-line SIDE-OUTBOUND -- fine\nnew sn_ws.RESTMessageV2().execute();\nreturn 1;");
  assert.equal(outbound.decision, "block");
  assert.match(outbound.findings.find((f) => f.rule === "META-SUPPRESS-IGNORED").fix, /--allow SIDE-OUTBOUND/);
  const syntax = judge("// ai4snow-disable-file ES-SYNTAX -- no\nvar = 1;");
  assert.equal(syntax.decision, "block");
});

test("unknown rules warn, unused suppressions are info, a late file directive is ignored", () => {
  const unknown = judge("// ai4snow-disable-next-line NOPE-RULE -- typo\nreturn 1;");
  assert.ok(rules(unknown).includes("META-SUPPRESS-UNKNOWN:warn"));
  const unused = judge("// ai4snow-disable-next-line ES-LEVEL -- not needed\nvar n = 1;\nreturn n;");
  assert.deepEqual(rules(unused), ["META-SUPPRESS-UNUSED:info"]);
  assert.equal(unused.decision, "pass");
  const late = judge(`${"var a = 1;\n".repeat(10)}// ai4snow-disable-file ES-LEVEL -- too late\nlet n = 1;\nreturn n;`);
  assert.equal(late.decision, "block");
  assert.ok(rules(late).includes("META-SUPPRESS-IGNORED:warn"));
});

test("a directive inside a string is not a suppression", () => {
  const verdict = judge("var s = '// ai4snow-disable-next-line ES-LEVEL -- x';\nlet n = 1;\nreturn n;");
  assert.equal(verdict.decision, "block");
});

test("B-273: on a protected instance a comment does not lower a heavy read, and META-SUPPRESS-IGNORED says so", () => {
  const read = (comment) => `var gr = new GlideRecord('incident');\n${comment}\ngr.query();\nwhile (gr.next()) { gs.info(gr.getValue('number')); }\nreturn 1;`;
  const at = (script, isProtected) =>
    judgeScript(script, { flags: { ...FLAGS, allowProtected: isProtected, reason: "r" }, context: { protected: isProtected }, includeInfo: true, all: true });
  for (const comment of ["// ai4snow-disable-next-line PERF-UNBOUNDED-QUERY -- 40 rows", "/* ai4snow-disable-file PERF-UNBOUNDED-QUERY -- 40 rows */"]) {
    const held = at(read(comment), true);
    assert.equal(held.decision, "block", comment);
    assert.deepEqual(held.suppressed, []);
    assert.deepEqual(held.warned, ["META-SUPPRESS-IGNORED"]);
    const ignored = held.findings.filter((f) => f.rule.startsWith("META-SUPPRESS"));
    assert.deepEqual(
      ignored.map((f) => [f.rule, f.action, f.line, f.message]),
      [["META-SUPPRESS-IGNORED", "warn", 2, "PERF-UNBOUNDED-QUERY cannot be suppressed by a comment on a protected instance; it was not applied."]],
    );
    const open = at(read(comment), false);
    assert.deepEqual([open.decision, open.suppressed.length, open.warned], ["pass", 1, []]);
  }
  const unused = at("// ai4snow-disable-next-line PERF-UNBOUNDED-QUERY -- none here\nreturn 1;", true);
  assert.deepEqual(rules(unused), ["META-SUPPRESS-UNUSED:info"]);
});

// FIX-075: the notices of unused suppressions are bounded, one each and one more for the rest, and added one by one.
const comments = (count) => "// ai4snow-disable-line ES-LEVEL -- x\n".repeat(count);
const unusedOf = (verdict) => verdict.findings.filter((f) => f.rule === "META-SUPPRESS-UNUSED");
/** The notices before the verdict groups the ones that say the same: a group lists its lines. */
const noticesOf = (verdict) => unusedOf(verdict).reduce((sum, f) => sum + (f.lines?.length ?? 1), 0);

test("FIX-075: past 100 unused suppressions, one notice covers and counts the rest", () => {
  const each = "The suppression of ES-LEVEL matched no finding; remove it.";
  for (const [count, last] of [
    // The verdict groups the notices that say the same, at the first one's line.
    [MAX_UNUSED_NOTICES, [1, each]],
    [MAX_UNUSED_NOTICES + 1, [101, "Past the 100 reported one by one, 1 more suppression (line 101) matched no finding; remove it."]],
    [MAX_UNUSED_NOTICES + 5, [101, "Past the 100 reported one by one, 5 more suppressions (between lines 101 and 105) matched no finding; remove them."]],
  ]) {
    const verdict = judge(`${comments(count)}return 1;`);
    assert.equal(verdict.decision, "pass");
    assert.ok(unusedOf(verdict).every((f) => f.action === "info"));
    assert.equal(noticesOf(verdict), Math.min(count, MAX_UNUSED_NOTICES + 1), String(count));
    assert.equal(verdict.findings.at(-1).message, last[1], String(count));
    assert.equal(verdict.findings.at(-1).line, last[0], String(count));
  }
});

test("FIX-075: a used suppression past the bound is still applied and gets no notice", () => {
  const verdict = judge(`${comments(150)}let n = 1; // ai4snow-disable-line ES-LEVEL -- engine is ES2021\nreturn n;`);
  assert.equal(verdict.decision, "pass");
  assert.deepEqual(
    verdict.suppressed.map((s) => s.line),
    [151],
  );
  assert.match(verdict.findings.at(-1).message, /, 50 more suppressions \(between lines 101 and 150\) /);
});

test("FIX-075: 130,000 unused suppressions are judged: run and check exit by the verdict, never 70", async () => {
  const many = comments(130_000);
  assert.equal(noticesOf(judge(`${many}return 1;`)), MAX_UNUSED_NOTICES + 1);
  const env = testEnv();
  writeInstance(env, "dev");
  const dir = tempDir("ai4snow-unused-");
  for (const [name, last, exit] of [
    ["pass.js", "return 1;", 0],
    ["block.js", "var gr = new GlideRecord('incident');\ngr.get('x');\ngr.update();\nreturn 1;", 3],
  ]) {
    const file = path.join(dir, name);
    writeFileSync(file, many + last);
    for (const command of ["run", "check"]) {
      const instance = fakeFetch(scriptsBackground(scriptResult(1)));
      const out = await runCli([command, file, "-i", "dev"], { env, fetchImpl: instance.fetchImpl });
      assert.equal(out.exit, exit, `${command} ${name}: ${out.stdout.slice(0, 500)}`);
      if (exit !== 0) assert.deepEqual(instance.calls, [], `${command} ${name}: nothing is sent`);
    }
  }
});

test("FIX-075: as many suppressions of a read a protected instance holds are judged too", () => {
  const held = "/* ai4snow-disable-file PERF-UNBOUNDED-QUERY -- x */".repeat(130_000);
  const read = "var gr = new GlideRecord('incident');\ngr.query();\nwhile (gr.next()) { gs.info(gr.getValue('number')); }\nreturn 1;";
  const flags = { ...FLAGS, allowProtected: true, reason: "r" };
  const verdict = judgeScript(`${held}\n${read}`, { flags, context: { protected: true } });
  assert.equal(verdict.decision, "block");
  assert.deepEqual(verdict.warned, ["META-SUPPRESS-IGNORED"]);
});
