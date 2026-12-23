// Isolate the escape analysis workload under the same test timeout (CHORE-013).
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { analyzeScript, createSource, parseSource } from "../../build/analyzer/index.js";
import { recordEscapes } from "../../build/analyzer/record-escapes.js";
import { walk } from "../../build/analyzer/walk.js";
import { assertLinear } from "../support/timing.mjs";
import { tempDir } from "../support/tmp.mjs";

const bin = new URL("../../build/bin.js", import.meta.url);
const LINEAR = 3;

// FIX-285 review round 1: a scope member by its bare name inside `with` is read off the objects around it once, so a
// read costs the same however many statements nest around it, and memory stays bounded: read off each, a read held a
// pending finding for each (640,000 at the memory check's size, past a 96 MB heap). A finding per line, whatever the depth.
test("a scope member by its bare name inside nested with statements is refused at a cost and in memory each read bounds (FIX-285)", () => {
  const nested = (depth, reads) =>
    `function kgfixRead() {\n${"with ({ a: 1 }) {\n".repeat(depth)}${"gs.info(String(caller));\n".repeat(reads)}${"}\n".repeat(depth)}}\nkgfixRead();`;
  const analysis = assertLinear(analyzeScript, (reads) => nested(64, reads), [400, 3_200], LINEAR, "bare scope members inside nested with");
  assert.equal(analysis.findings.filter((f) => f.rule === "META-WRAPPER-INTERNAL").length, 3_200);
  const child = spawnSync(process.execPath, ["--max-old-space-size=96", fileURLToPath(bin), "check", "-"], {
    input: nested(200, 3_200),
    encoding: "utf8",
    env: { PATH: process.env.PATH, AI4SNOW_HOME: tempDir("ai4snow-quality-cli-") },
  });
  assert.equal(child.status, 3, child.stderr.slice(0, 500));
  const doc = JSON.parse(child.stdout);
  assert.equal(doc.analysis.decision, "block");
  // The document shows ten findings, the never list's first: its ten rows with `with` in reach fill it (B-946).
  assert.ok(doc.analysis.findings.every((f) => f.never) && doc.analysis.omitted > 0);
  // The full list of the same script holds the wrapper's finding of each read.
  assert.equal(analyzeScript(nested(200, 3_200)).findings.filter((f) => f.rule === "META-WRAPPER-INTERNAL").length, 3_200);
});

// FIX-285 review round 1: lists and objects given to functions as their receivers, each read once for what it holds.
test("thousands of lists given to functions as their receivers are judged in linear time (FIX-285)", () => {
  const script = (n) =>
    "var gr = new GlideRecord(A4S.params.kgfixTable); gr.get(kgfixId);\n" +
    Array.from(
      { length: n },
      (_, i) => `var kgfixRows${i} = [];\nkgfixRows${i}.push(gr);\nkgfixRun.call(kgfixRows${i});\n[0].forEach(kgfixRun, { r: kgfixRows${i} });`,
    ).join("\n");
  const analysis = assertLinear(analyzeScript, script, [250, 2_000], LINEAR, "lists given as receivers");
  assert.ok(analysis.findings.filter((f) => f.rule === "WRITE-UNRESOLVED-TABLE").length >= 2_000);
});

// FIX-285 review round 2: functions put on records and on objects that hold them, and functions that close over a chain
// of objects, each read once (one reading of what code the analyzer does not see reaches).
test("thousands of functions put on records, and of functions closing over objects, are judged in linear time (FIX-285)", () => {
  const script = (n) =>
    "var kgfixRun = kgfixLib.run;\n" +
    Array.from(
      { length: n },
      (_, i) =>
        `var gr${i} = new GlideRecord(A4S.params.kgfixTable); gr${i}.get(kgfixId); gr${i}.toString = kgfixRun;\n` +
        `var box${i} = { r: gr${i}, toJSON: kgfixRun, prev: function () { return ${i > 0 ? `box${i - 1}` : "null"}; } };\nkgfixRun.call(box${i});`,
    ).join("\n");
  const analysis = assertLinear(analyzeScript, script, [250, 2_000], LINEAR, "functions put on records and objects");
  assert.ok(analysis.findings.filter((f) => f.rule === "WRITE-UNRESOLVED-TABLE").length >= 2_000);
});

test("FIX-285: every argument collected by a rest parameter is handed on", () => {
  for (const [table, expected] of [
    ["A4S.params.t", "WRITE-UNRESOLVED-TABLE"],
    ["'sys_user_role'", "NEVER-CONTROL"],
    ["'incident'", undefined],
  ]) {
    for (const args of ["r", "1,r", "1,2,r"]) {
      const script = `var r=new GlideRecord(${table}); function take(first,...rs){other.keep(rs);} take(0,${args});`;
      const rules = analyzeScript(script).findings.map((f) => f.rule);
      assert.equal(rules.includes("WRITE-UNRESOLVED-TABLE"), expected === "WRITE-UNRESOLVED-TABLE", script);
      assert.equal(rules.includes("NEVER-CONTROL"), expected === "NEVER-CONTROL", script);
    }
  }
});

function escapesFor(script) {
  const source = createSource(script);
  const { program } = parseSource(source);
  let escapes;
  walk(
    program,
    [
      {
        name: "record-escapes",
        finish(ctx) {
          escapes = recordEscapes(ctx);
        },
      },
    ],
    { source },
  );
  return escapes;
}

test("FIX-285: a receiver cycle is uncertain once and a shared callback is visited once", () => {
  const start = "var r=new GlideRecord('incident'); function read(){ return this.getValue('number'); } ";
  const run = (body) => escapesFor(start + "function use(f){ f.call(r); " + body + " } use(read);").filter((e) => e.kind === "run");
  assert.equal(run("use(f); use(f);").length, 1);
  assert.equal(run("").length, 0);
  assert.equal(
    escapesFor(start + "function apply(f){ f.call(r); } function relay(g){ apply(g); apply(g); } relay(read);").filter((e) => e.kind === "run").length,
    0,
  );
});

test("FIX-285: wide calls and shared record prototypes scale with script size", () => {
  const manyArgs = (n) => "function take(...rs){} var r=new GlideRecord('incident'); take(" + Array(n).fill("r").join(",") + ");";
  const prototypes = (n) =>
    Array.from(
      { length: n },
      (_, i) => `GlideRecord.prototype.show${i}=function(){return this.getValue('number');}; var rec${i}=new GlideRecord('incident');`,
    ).join("\n");
  assert.equal(assertLinear(escapesFor, manyArgs, [500, 4000], LINEAR, "rest arguments").filter((e) => e.kind === "handoff").length, 4000);
  assertLinear(escapesFor, prototypes, [100, 800], LINEAR, "shared prototypes");
});

// FIX-285 review round 3: each use of a record is read once for its class and the never list's place of its table, also
// through the script's own functions (their parameters, returns and this) and on the text scan, so what code the
// analyzer does not see may write costs no more with the number of records, tables or calls.
test("thousands of records handed through the script's own functions and to code the analyzer does not see are judged in linear time, on both paths (FIX-285)", () => {
  const script = (prefix) => (n) =>
    prefix +
    "function kgfixOpen(r) { return r; }\nfunction kgfixShow() { gs.info(this.getValue('number')); }\n" +
    Array.from(
      { length: n },
      (_, i) =>
        `var gr${i} = new GlideRecord(${i % 2 ? "A4S.params.kgfixTable" : `'x_kg_t${i}'`}); gr${i}.get(kgfixId);\n` +
        `kgfixShow.call(kgfixOpen(gr${i}));\nkgfixLib.keep([gr${i}], { r: gr${i} });`,
    ).join("\n");
  for (const [path, prefix] of [
    ["", ""],
    [", on the text scan", "for each (var kgfixItem in kgfixItems) {}\n"],
  ]) {
    const analysis = assertLinear(analyzeScript, script(prefix), [250, 2_000], LINEAR, `records handed on${path}`);
    assert.ok(analysis.findings.filter((f) => f.rule === "WRITE-UNRESOLVED-TABLE").length >= 1_000, path);
  }
});

test("thousands of undeclared aliases of A4S, each read after or before its assignment, are judged in linear time (FIX-140)", () => {
  const script = (n) =>
    Array.from({ length: n }, (_, i) =>
      i % 2
        ? `var kgfixRec${i} = kgfixApi${i}.table('x_kg_table');\nkgfixRec${i}.insert();\nkgfixApi${i} = A4S;`
        : `kgfixApi${i} = A4S;\nvar kgfixRec${i} = kgfixApi${i}.table('x_kg_table');\nkgfixRec${i}.insert();`,
    ).join("\n");
  const analysis = assertLinear(analyzeScript, script, [500, 4_000], LINEAR, "undeclared aliases");
  // Only the first is assigned before anything that may run code; each other is read before its assignment, or after code.
  assert.equal(analysis.findings.filter((f) => f.rule === "WRITE-UNRESOLVED-TABLE").length, 4_000 - 1);
});

test("records handed to thousands of functions that may be entered in ways the analyzer does not see are judged in linear time (FIX-140)", () => {
  const script = (n) =>
    "var kgfixSave;\n" +
    Array.from({ length: n }, (_, i) =>
      i % 2
        ? `kgfixSave = function (r) {\n  r.insert();\n};\nkgfixSave(new GlideRecord('sys_user_has_role'));`
        : `function kgfixSave${i}(r) {\n  r.insert();\n}\nkgfixSave${i}(new GlideRecord('sys_user_has_role'));\nA4S.params.kgfix_list.forEach(kgfixSave${i});`,
    ).join("\n");
  const analysis = assertLinear(analyzeScript, script, [500, 4_000], LINEAR, "handed records");
  // A function handed out keeps the table of the call the analyzer sees; one name given thousands of functions gives none.
  const count = (rule) => analysis.findings.filter((f) => f.rule === rule).length;
  assert.deepEqual([count("WRITE-SECURITY-TABLE"), count("WRITE-UNRESOLVED-TABLE")], [2_000, 4_000]);
});
