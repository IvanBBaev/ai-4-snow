// The live tier's scenarios. Each body talks to a target session (`session.cli(argv,
// { stdin })`, see harness.mjs) and never knows whether it reaches the PDI
// (live.test.js) or the replay fixtures in test/live/fixtures (dry-run.test.js).
// Read-only only: the scripts return constants or read sys_* metadata.

import assert from "node:assert/strict";
import { EXIT } from "../../build/errors.js";

/** 3 MiB of "x": large enough to stress the transfer and the stdout cap (B-014). */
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
      const { exit, json } = await session.cli(["run", "--no-history"], { stdin: "return (;" });
      assert.equal(exit, EXIT.script);
      assert.equal(json.failure, "script");
      assert.equal(json.ran, "yes");
      assert.equal(json.returned, false, "the echoed wrapper source is never read as a result");
      assert.equal(typeof json.platformError, "string");
    },
  },
  {
    id: "large-result",
    title: "a 3 MB result",
    replay: {
      expand: (exchanges) =>
        exchanges.map((e) => (e.response.body.includes("{{LARGE_RESULT}}") ? { ...e, response: { ...e.response, body: e.response.body.replace("{{LARGE_RESULT}}", "x".repeat(LARGE_RESULT_CHARS)) } } : e)),
    },
    async body(session) {
      const { exit, json, stderr } = await session.cli(["run", "--no-history"], { stdin: `return new Array(${LARGE_RESULT_CHARS} + 1).join('x');` });
      assert.equal(exit, EXIT.ok, stderr);
      assert.equal(typeof json.result, "string");
      assert.equal(json.result.length, LARGE_RESULT_CHARS);
      assert.match(json.result, /^x+$/);
      // B-014 adds the stdout cap: then the result is spilled to a file and this asserts the spill.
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
      assert.ok(elapsedMs < 20_000, `gave up after ${elapsedMs} ms`);
      // B-007 adds the server-side cancel and the logout after a timeout; the fixture then gains those exchanges.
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
