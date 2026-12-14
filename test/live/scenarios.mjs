// The live tier's scenarios. Each body talks to a target session (`session.cli(argv,
// { stdin })`, see harness.mjs) and never knows whether it reaches the PDI
// (live.test.js) or the replay fixtures in test/live/fixtures (dry-run.test.js).
// Read-only only: the scripts return constants or read sys_* metadata.

import assert from "node:assert/strict";
import { EXIT } from "../../build/errors.js";
import { DEFAULT_MAX_RESULT_KB } from "../../build/protocol.js";

/** 3 MiB of "x": three times the 1 MB `--max-result` cap (R-19, I2-PLAT-08). */
export const LARGE_RESULT_CHARS = 3 * 1024 * 1024;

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
      // The page carries no marker of the wrapper: its recording (B-138) shows the platform's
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
    title: "a 3 MB result against the 1 MB cap",
    async body(session) {
      const stdin = `return new Array(${LARGE_RESULT_CHARS} + 1).join('x');`;
      // I2-PLAT-08: `--max-result` caps the result's JSON at 1 MB by default, and the wrapper the
      // CLI posts carries the cap, so the 3 MB never cross the wire.
      const cap = DEFAULT_MAX_RESULT_KB * 1024;
      const { exit, json, stdout, stderr } = await session.cli(["run", "--no-history"], { stdin });
      assert.equal(exit, EXIT.ok, stderr);
      // The capped marker came back instead of the result: the result's length and shape only.
      assert.deepEqual([json.ok, json.ran, json.returned, json.result], [true, "yes", false, undefined]);
      assert.deepEqual(json.resultCapped, { chars: LARGE_RESULT_CHARS + 2, shape: "string", limit: cap });
      assert.ok(
        json.warnings?.some((warning) => warning.includes("above the --max-result cap")),
        JSON.stringify(json.warnings),
      );
      assert.equal(json.truncated, undefined, "nothing to spill: the result stayed on the instance");
      assert.ok(Buffer.byteLength(stdout) <= 16_384, `stdout is ${Buffer.byteLength(stdout)} bytes`);
      // The dry run comes last: a recording is described by its session's first run (harness.mjs).
      // The wrapper alone is above the default stdout budget, which would spill it.
      const dry = await session.cli(["run", "--dry-run", "--show-wrapped", "--max-stdout", "65536"], { stdin });
      assert.equal(dry.exit, EXIT.ok, dry.stderr);
      assert.ok(dry.json.wrapped?.includes(`"max":${cap}`), "the posted wrapper carries the 1 MB cap");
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
