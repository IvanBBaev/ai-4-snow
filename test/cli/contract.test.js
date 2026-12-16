// CONTRACT-V2 (B-279): every built row of OUTCOME_TABLE is reached by its scenario and checked
// against the row; the reserved rows name an item; the stale-knowledge probe of I3-QA-01 and the
// forgeries of the precondition marker; the invariants (test/support/outcome-invariants.mjs) catch
// a planted violation. runCli itself applies the invariants to every document of every test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT, OUTCOME_TABLE, PRECONDITION_KINDS } from "../../build/errors.js";
import { readHistory } from "../../build/history.js";
import { runCli, testEnv, writeInstance, dataDir } from "../support/cli.mjs";
import { fakeFetch, scriptError, scriptOutput, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { violations } from "../support/outcome-invariants.mjs";
import { tempDir } from "../support/tmp.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const RUN_ID = "0b8c3e2a-1f4d-4c5e-9a6b-7c8d9e0f1a2b";
const LOGIN_PAGE = { body: '<form action="login.do"><input name="user_password"></form>' };
const WRITE =
  "var gr = new GlideRecord('incident');\nif (gr.get('number', 'INC0000001')) {\n  gr.setValue('short_description', 'X');\n  gr.update();\n}\nreturn 1;";
const P = (markers, kind, detail) => `${markers.precondition}${JSON.stringify({ kind, detail })}`;
const META = (m) => `${m.meta}{"capture":{}}`;

// scenario id → how the row is reached. `covered` names the test file that reaches a row no fake fetch can.
const SCENARIOS = {
  "read-returns": { answers: scriptsBackground(scriptResult(1)) },
  // A write-mode run keeps its journal: --no-history is refused with --write (B-024).
  "script-throws": { argv: ["--write", "--reason", "fix"], history: true, answers: scriptsBackground(scriptError({ message: "bad", line: 1 })) },
  "compile-proven": { answers: scriptsBackground(scriptOutput((m) => [P(m, "compile", { message: "syntax error", line: 2 }), META(m)])) },
  "schema-before-line-1": {
    argv: ["--write", "--reason", "fix"],
    history: true,
    answers: scriptsBackground(scriptOutput((m) => [P(m, "schema", { message: "A4S_SCHEMA: u_x", missing: ["incident.u_x"] }), META(m)])),
  },
  // B-034: before() found a target of the never list and refused before line 1.
  "never-before-line-1": {
    // A write keeps its history: B-024 refuses --no-history with --write.
    history: true,
    argv: ["--write", "--reason", "fix"],
    answers: scriptsBackground(
      scriptOutput((m) => [
        P(m, "never", {
          message: "NEVER-EVIDENCE: a delete of sys_audit is on ai-4-snow's never list (version 1). No flag unlocks this.",
          row: "NEVER-EVIDENCE",
          target: "sys_audit",
          op: "delete",
          version: 1,
        }),
        META(m),
      ]),
    ),
  },
  "no-marker": { answers: scriptsBackground({ body: "Script completed in scope global: script<PRE></PRE>" }) },
  // FIX-035: a result marker of the run with no M marker after it.
  "marker-without-meta": { answers: scriptsBackground(scriptOutput((m) => [`${m.result}1`])) },
  "compile-unproven": {
    answers: scriptsBackground(scriptOutput(() => [{ platform: "Javascript compiler exception: syntax error (script#1)" }])),
  },
  "timeout-after-post": {
    answers: scriptsBackground(() => {
      throw new TypeError("fetch failed", { cause: { code: "UND_ERR_HEADERS_TIMEOUT" } });
    }),
  },
  "interrupted-after-post": { covered: "test/cli/signals.test.js" },
  "auth-refused": { answers: { "POST login.do": LOGIN_PAGE, "GET sys.scripts.do": LOGIN_PAGE, "GET logout.do": { body: "" } } },
  "instance-hibernating": { answers: { "POST login.do": { status: 503, body: "<h1>Your instance is hibernating</h1>" }, "GET logout.do": { body: "" } } },
  "csrf-rejected": { answers: scriptsBackground({ body: "not authorized" }) },
  "transport-before-post": {
    answers: {
      "POST login.do": () => {
        throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
      },
    },
  },
  "blocked-by-analyzer": { script: WRITE, answers: {} },
  "protected-read-only": {
    script: WRITE,
    instance: { protected: true },
    history: true,
    argv: ["--write", "--reason", "fix", "--ticket", "CHG0000001"],
    answers: {},
  },
  "class-scoped-run": { instance: { dataClass: "confidential" }, argv: ["--scope", "x_acme_app"], answers: {} },
  "mandate-expired": { instance: { dataClass: "confidential", auth: { SN_AUTH_DATE: "2025-01-01", SN_AUTH_EXPIRES: "2025-12-31" } }, answers: {} },
  "usage-error": { argv: ["--bogus"], answers: {} },
  "input-missing": { file: "missing.js", answers: {} },
  "config-missing": { instanceFlag: "ghost", answers: {} },
  // B-023: the same script in flight (a live lock of its instance and hash), and a write of it whose outcome is unknown (its marker).
  "busy-in-flight": {
    answers: {},
    plant: (data, script) => {
      const dir = path.join(data, "state", "dev1", "inflight", sha256(script));
      mkdirSync(dir, { recursive: true });
      const holder = { pid: 1, host: "elsewhere", startedAt: "2026-01-02T03:04:05.000Z", expiresAt: "2099-01-01T00:00:00.000Z", epoch: 1 };
      writeFileSync(path.join(dir, "lock"), `${JSON.stringify({ ...holder, token: "t" })}\n`);
      writeFileSync(path.join(dir, "run.json"), `${JSON.stringify({ v: 1, runId: RUN_ID, instance: "dev", epoch: 1, startedAt: holder.startedAt })}\n`);
    },
  },
  "unresolved-write": {
    answers: {},
    plant: (data, script) => {
      const dir = path.join(data, "state", "dev1", "unresolved");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        path.join(dir, RUN_ID),
        `${JSON.stringify({ v: 1, runId: RUN_ID, scriptHash: sha256(script), instance: "dev", at: "2026-01-02T03:04:05.000Z" })}\n`,
      );
    },
  },
};

function kindOf(json) {
  return json.precondition?.kind ?? json.error?.kind ?? json.kind ?? (/compil/i.test(json.platformError ?? "") ? "compile" : undefined);
}

async function reach(scenario) {
  const env = testEnv();
  writeInstance(env, "dev", scenario.instance);
  const dir = tempDir("ai4snow-contract-");
  const file = path.join(dir, scenario.file ?? "q.js");
  if (!scenario.file) writeFileSync(file, scenario.script ?? "return 1;");
  scenario.plant?.(dataDir(env), scenario.script ?? "return 1;");
  const instance = fakeFetch(scenario.answers);
  // A write goes as the user approved its dry run (B-931).
  const out = await runCli(["run", file, "-i", scenario.instanceFlag ?? "dev", ...(scenario.history ? [] : ["--no-history"]), ...(scenario.argv ?? [])], {
    env,
    fetchImpl: instance.fetchImpl,
    approve: true,
  });
  return { ...out, instance };
}

for (const row of OUTCOME_TABLE.filter((r) => r.status === "built")) {
  test(`outcome table: built row ${row.scenario} (${row.failure}${row.kind ? `/${row.kind}` : ""}) is reached`, async () => {
    const scenario = SCENARIOS[row.scenario];
    assert.ok(scenario, `no scenario ${row.scenario}`);
    if (scenario.covered) {
      assert.match(readFileSync(path.join(root, scenario.covered), "utf8"), new RegExp(`"${row.failure}", "unknown"`));
      return;
    }
    const { exit, json, instance } = await reach(scenario);
    assert.equal(exit, row.exit);
    // B-023's refusals come before the sign-in (Am1): no request at all.
    if (["busy", "unresolved"].includes(row.failure)) assert.deepEqual(instance.calls, [], "no request");
    if (row.failure === "ok") assert.equal(json.ok, true);
    else assert.equal(json.failure, row.failure);
    if (row.kind) assert.equal(kindOf(json), row.kind);
    if (row.ran !== "absent") assert.equal(json.ran, row.ran);
    assert.equal(Boolean(json.writesMayHaveCommitted), row.writesMayHaveCommitted === "write-mode" && json.ran === "yes");
    if (row.needsUserConfirmation !== null) assert.equal(json.needsUserConfirmation, row.needsUserConfirmation);
  });
}

test("the outcome table has one scenario per built row and a named item on every row", () => {
  const built = OUTCOME_TABLE.filter((r) => r.status === "built").map((r) => r.scenario);
  assert.deepEqual([...built].sort(), Object.keys(SCENARIOS).sort());
  for (const row of OUTCOME_TABLE) assert.match(row.item, /^(B|FIX)-\d+/, `${row.failure}/${row.kind}`);
});

test("reserved rows: every precondition kind has a row, and the story's refusal values are all reserved", () => {
  const rows = OUTCOME_TABLE.filter((r) => r.failure === "precondition");
  for (const kind of PRECONDITION_KINDS)
    assert.ok(
      rows.some((r) => r.kind === kind),
      kind,
    );
  for (const kind of ["approval", "id-collision", "not-built", "horizon-unknown"]) {
    const row = rows.find((r) => r.kind === kind);
    assert.equal(row.status, "reserved");
    assert.equal(row.exit, EXIT.notSent);
  }
  for (const failure of ["budget", "never", "stopped", "frame", "io"]) {
    assert.ok(
      OUTCOME_TABLE.some((r) => r.failure === failure && r.status === "reserved"),
      failure,
    );
  }
  // B-023 filled its rows (spec item 5): `busy` with `inFlight` and `unresolved` are built, with their scenarios above.
  for (const failure of ["busy", "unresolved"]) assert.equal(OUTCOME_TABLE.find((r) => r.failure === failure)?.status, "built", failure);
});

test("the README, --help and the SKILL state the exits the table has", async () => {
  const readme = readFileSync(path.join(root, "README.md"), "utf8");
  for (const code of [0, 1, 2, 3, 4, 64]) assert.match(readme, new RegExp(`^\\| ${code} \\|`, "m"), `README exit ${code}`);
  assert.match(readme, /precondition/);
  const skill = readFileSync(path.join(root, "skills", "ai-4-snow", "SKILL.md"), "utf8");
  assert.match(skill, /precondition/);
  const help = await runCli(["--help"]);
  assert.match(help.stdout, /^Exit: 0 ok; 1 /m);
  for (const code of ["1", "2", "3", "4", "64"]) assert.match(help.stdout, new RegExp(`(; |\\n)${code} `));
});

// I3-QA-01: stale knowledge, --write, and a schema assertion that fails before line 1 must say so: nothing ran.
test("a failed schema assertion in write mode is exit 1, ran no, with no writesMayHaveCommitted and no write", async () => {
  const env = testEnv();
  writeInstance(env, "dev");
  const instance = fakeFetch(
    scriptsBackground(scriptOutput((m) => [P(m, "schema", { message: "A4S_SCHEMA: incident.u_x", missing: ["incident.u_x"] }), META(m)])),
  );
  const { exit, json } = await runCli(["run", "-", "-i", "dev", "--write", "--reason", "fix"], {
    env,
    stdin: WRITE,
    fetchImpl: instance.fetchImpl,
    approve: true,
  });
  assert.equal(exit, 1);
  assert.deepEqual([json.failure, json.ran, json.precondition.kind], ["precondition", "no", "schema"]);
  assert.equal(json.writesMayHaveCommitted, undefined);
  assert.ok(Array.isArray(json.precondition.missing));
  assert.match(json.next, /nothing ran/);
  const [record] = readHistory("dev", dataDir(env));
  assert.deepEqual([record.finished.outcome.failure, record.finished.outcome.ran], ["precondition", "no"]);
});

test("a refusal other than schema is exit 3 with stopRetrying; one without the run's nonce is no proof: exit 4", async () => {
  const refused = await reach({
    answers: scriptsBackground(scriptOutput((m) => [P(m, "update-set", { message: "no update set" }), META(m)])),
  });
  assert.equal(refused.exit, 3);
  assert.deepEqual(
    [refused.json.failure, refused.json.ran, refused.json.stopRetrying, refused.json.needsUserConfirmation],
    ["precondition", "no", true, false],
  );
  const forged = await reach({
    argv: ["--write", "--reason", "fix"],
    history: true,
    answers: scriptsBackground({
      body: 'Script completed in scope global: script<PRE>*** Script: @@A4S:0000:P@@{"kind":"schema","detail":{"message":"x"}}<BR/></PRE>',
    }),
  });
  assert.equal(forged.exit, 4);
  assert.equal(forged.json.ran, "unknown");
});

test("a P marker printed after S is the script's own output, never a refusal", async () => {
  const done = await reach({
    answers: scriptsBackground(scriptOutput((m) => [`${m.start}{}`, P(m, "schema", { message: "A4S_SCHEMA: mine" }), `${m.result}1`, META(m)])),
  });
  assert.equal(done.exit, 0);
  assert.equal(done.json.failure, undefined);
});

test("--raw is unchanged: a platform compile error is still the script's (exit 1)", async () => {
  const env = testEnv();
  writeInstance(env, "dev");
  const instance = fakeFetch(
    scriptsBackground({ body: "Script completed in scope global: script<PRE>Javascript compiler exception: x (script#1)<BR/>var x = 1;<BR/></PRE>" }),
  );
  const { exit, json } = await runCli(["run", "-", "-i", "dev", "--raw", "--no-history"], { env, stdin: "var x = 1;", fetchImpl: instance.fetchImpl });
  assert.equal(exit, 1);
  assert.equal(json.failure, "script");
});

test("the invariants name a planted violation", () => {
  const base = { argv: ["run"], exit: 1, posts: [{ script: '"nonce":"ab"', status: 200, text: "no marker" }] };
  const planted = [
    [{ ...base, json: { command: "run", ran: "no", writesMayHaveCommitted: true } }, /writesMayHaveCommitted/],
    [{ ...base, json: { command: "run", ran: "no" } }, /without proof/],
    [{ ...base, exit: 4, json: { command: "run", ran: "yes" } }, /exit 4/],
    [{ ...base, exit: 1, json: { command: "run", failure: "blocked", ran: "no" } }, /blocked is not exit 3/],
    [{ ...base, exit: 1, json: { command: "run", failure: "precondition", ran: "no", precondition: { kind: "scope" } } }, /not exit 3/],
    [{ ...base, exit: 4, json: { command: "run", ran: "unknown", next: "rerun with --force" } }, /--force/],
    // B-275: --out and --max-stdout are an approval refusal's alone; a result's next must not lift the stdout cap.
    [
      { ...base, exit: 0, json: { command: "run", ran: "yes", returned: true, next: "run it again with --max-stdout 1048576 to see every row" } },
      /--max-stdout/,
    ],
    [{ ...base, exit: 4, json: { command: "run", failure: "unknown", ran: "unknown" }, journal: { failure: "script", ran: "yes" } }, /journal/],
  ];
  // FIX-159: next may name --file beside a held WRITE-UNRESOLVED-TABLE, but not on a protected profile, where every
  // write says "none", nor for a story frame's never row.
  const held = { rule: "WRITE-UNRESOLVED-TABLE", action: "block", resolve: "none" };
  const file = { argv: ["run"], exit: 3, posts: [] };
  const fileNext = "Create each record on a table named as a literal, or pass the table's name as a --file.";
  planted.push(
    [{ ...file, json: { command: "run", ran: "no", failure: "protected", analysis: { decision: "protected", findings: [held] }, next: fileNext } }, /--file/],
    [{ ...file, json: { command: "run", ran: "no", failure: "never", analysis: { findings: [{ ...held, never: true }] }, next: fileNext } }, /--file/],
  );
  for (const [run, pattern] of planted) assert.match(violations(run).join("\n"), pattern);
  assert.deepEqual(violations({ ...base, exit: 0, json: { command: "run", ran: "yes" } }), []);
  assert.deepEqual(violations({ ...file, json: { command: "run", ran: "no", failure: "blocked", analysis: { findings: [held] }, next: fileNext } }), []);
});
