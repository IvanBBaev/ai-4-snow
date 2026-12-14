// The live tier's scenarios. Each body talks to a target session (`session.cli(argv,
// { stdin })`, see harness.mjs) and never knows whether it reaches the PDI
// (live.test.js) or the replay fixtures in test/live/fixtures (dry-run.test.js).
// Read-only only: the scripts return constants or read sys_* metadata.

import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { EXIT } from "../../build/errors.js";
import { CHUNK_SIZE } from "../../build/protocol.js";

/** 3 MiB of "x": large enough to stress the transfer and the stdout cap (B-014). */
export const LARGE_RESULT_CHARS = 3 * 1024 * 1024;

/** The printed lines of the large result as wrapper v2 emits them: numbered chunks of its JSON (B-217), then the meta marker. */
function largeResultLines() {
  const json = JSON.stringify("x".repeat(LARGE_RESULT_CHARS));
  const total = Math.ceil(json.length / CHUNK_SIZE);
  return Array.from(
    { length: total },
    (_, i) => `*** Script: @@A4S:{{NONCE}}:R#${i + 1}/${total}@@${json.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE).replace(/"/g, "&quot;")}<BR/>`,
  )
    .concat(`*** Script: @@A4S:{{NONCE}}:M@@{&quot;capture&quot;:{}}<BR/>`)
    .join("");
}

export const SCENARIOS = [
  {
    id: "probe",
    title: "probe signs in and renders the form",
    async body(session) {
      const { exit, json, stderr } = await session.cli(["probe"]);
      assert.equal(exit, EXIT.ok, stderr);
      assert.equal(json.ok, true);
      assert.equal(json.ran, "no");
      assert.ok(json.formFields.includes("script"), "the form has a script field");
      assert.ok(!json.formFields.includes("sysparm_ck"), "the CSRF field is never listed");
    },
  },
  {
    id: "return-1",
    title: "return 1",
    async body(session) {
      const { exit, json, stderr } = await session.cli(["run", "--no-history"], { stdin: "return 1;" });
      assert.equal(exit, EXIT.ok, stderr);
      assert.equal(json.ok, true);
      assert.equal(json.ran, "yes");
      assert.equal(json.returned, true);
      assert.equal(json.result, 1);
    },
  },
  {
    id: "script-error",
    title: "a script error",
    async body(session) {
      const { exit, json } = await session.cli(["run", "--no-history"], { stdin: "throw new Error('ai-4-snow live tier: deliberate error');" });
      assert.equal(exit, EXIT.script);
      assert.equal(json.failure, "script");
      assert.equal(json.ran, "yes");
      assert.match(json.error.message, /deliberate error/);
      assert.equal(json.error.line, 1);
    },
  },
  {
    id: "compile-error",
    title: "a compile error",
    async body(session) {
      // The analyzer never sends a script that does not parse; ES2015 syntax parses, but
      // the platform's ES5 mode refuses it. --force sends it (ES-LEVEL is a fix finding).
      // The page carries no marker of the wrapper: its recording shows B-219 the platform's
      // wording, either of the two the CLI reads as a compile error (B-232).
      const { exit, json } = await session.cli(["run", "--no-history", "--force"], { stdin: "let x = 1;\nreturn x;" });
      // B-279: no marker of the wrapper proves nothing ran, so the page is unproven, not a compile error.
      assert.equal(exit, 4);
      assert.equal(json.failure, "unknown");
      assert.equal(json.ran, "unknown");
      assert.equal(json.returned, false, "the echoed wrapper source is never read as a result");
      assert.match(json.platformError, /^(Script compilation error|Javascript compiler exception)/);
      assert.ok(!json.logs.some((line) => line.includes("__ai4snowResult")), "the platform's echo of the wrapped script is not in logs");
    },
  },
  {
    id: "large-result",
    title: "a 3 MB result",
    replay: {
      expand: (exchanges) =>
        exchanges.map((e) =>
          e.response.body.includes("{{LARGE_RESULT}}")
            ? { ...e, response: { ...e.response, body: e.response.body.replace("{{LARGE_RESULT}}", largeResultLines()) } }
            : e,
        ),
    },
    async body(session) {
      const { exit, json, stdout, stderr } = await session.cli(["run", "--no-history"], { stdin: `return new Array(${LARGE_RESULT_CHARS} + 1).join('x');` });
      assert.equal(exit, EXIT.ok, stderr);
      // Above the 16 KB stdout budget the document is spilled to a file; stdout gets a summary.
      assert.ok(Buffer.byteLength(stdout) <= 16_384, `stdout is ${Buffer.byteLength(stdout)} bytes`);
      assert.equal(json.truncated, true);
      assert.equal(json.returned, true);
      assert.equal(json.result, undefined, "the result itself stays in the file");
      assert.ok(json.bytes > LARGE_RESULT_CHARS, `bytes: ${json.bytes}`);
      // The spill's advice is `spillHint`; `hint` stays the run's own (B-275).
      assert.ok(json.resultShape !== undefined && typeof json.spillHint === "string" && json.hint === undefined);
      try {
        assert.ok(existsSync(json.out), "the spill file exists");
        const spilled = JSON.parse(readFileSync(json.out, "utf8"));
        assert.equal(Buffer.byteLength(readFileSync(json.out)), json.bytes);
        assert.equal(spilled.ok, true);
        assert.equal(spilled.result.length, LARGE_RESULT_CHARS);
        assert.match(spilled.result, /^x+$/);
      } finally {
        rmSync(json.out, { force: true });
      }
    },
  },
  {
    id: "timeout",
    title: "a 30 s sleep with --timeout 5",
    replay: { hang: "POST /sys.scripts.do" },
    async body(session) {
      const { exit, json, elapsedMs } = await session.cli(["run", "--no-history", "--timeout", "5"], { stdin: "gs.sleep(30000);\nreturn 1;" });
      assert.equal(exit, EXIT.unknown);
      assert.equal(json.failure, "timeout");
      assert.equal(json.ran, "unknown");
      // The instance was asked to cancel the running transaction; the session then signed out
      // (the replay fixture checks the order: cancel_my_transaction.do, then logout.do).
      assert.equal(json.cancel, "requested");
      assert.ok(elapsedMs < 40_000, `gave up after ${elapsedMs} ms`);
    },
  },
  {
    id: "discover-count",
    title: "a discover dry run that counts tables only",
    async body(session) {
      // Counts only (no rows), like discover's first page; `discover` has no dry-run mode yet.
      const script = [
        "var ga = new GlideAggregate('sys_db_object');",
        "ga.addAggregate('COUNT');",
        "ga.query();",
        "var tables = ga.next() ? parseInt(ga.getAggregate('COUNT'), 10) : -1;",
        "var task = new GlideRecord('sys_db_object');",
        "task.addQuery('name', 'task');",
        "task.setLimit(1);",
        "task.query();",
        "return { tables: tables, hasTask: task.hasNext() };",
      ].join("\n");
      const { exit, json, stderr } = await session.cli(["run", "--no-history"], { stdin: script });
      assert.equal(exit, EXIT.ok, stderr);
      assert.ok(Number.isInteger(json.result.tables) && json.result.tables > 100, `tables: ${json.result.tables}`);
      assert.equal(json.result.hasTask, true);
    },
  },
];
