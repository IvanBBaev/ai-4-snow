import { test } from "node:test";
import assert from "node:assert/strict";
import { judgeScript } from "../../build/analyzer/verdict.js";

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
