// B-037 (CORR-UPDATE-UNLOADED; OD-54 I4-U5) through the CLI, against the fake Glide runtime.
// I4-SCR-04's p17, an update() after a get() whose result is ignored, inserted a new record when
// nothing matched and passed `check --write`. Now it is blocked in write mode with nothing sent;
// forced past the analyzer, its A4S.mustUpdate form throws before the write and nothing is
// inserted; the certain form holds against every flag.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { createRuntime, scriptsPageAnswer } from "../../eval/fake-glide/index.mjs";
import { runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";

const RULE = "CORR-UPDATE-UNLOADED";
const P17 = [
  "var gr = new GlideRecord('incident');",
  "gr.get('number', 'INC9999999');",
  "gr.short_description = 'Closed by script';",
  "gr.update();",
  "return gr.getUniqueValue();",
].join("\n");
const P17_HELPER = P17.replace("gr.update();", "A4S.mustUpdate(gr);");
const CERTAIN = "var gr = new GlideRecord('incident');\ngr.short_description = 'Closed by script';\nA4S.mustUpdate(gr);\nreturn 1;";
const WRITE = ["--write", "--reason", "close the incident"];

/**
 * A dev and a protected prod profile answered by one fake runtime, and the script in a file of its own. A run goes as
 * the user approved its dry run (B-931: a write outside a story is sent only with its approveHash); a dry run and check
 * as they are.
 */
function setup(script) {
  const env = testEnv();
  writeInstance(env, "dev");
  writeInstance(env, "prod", { protected: true });
  const file = path.join(tempDir("ai4snow-unloaded-"), "q.js");
  writeFileSync(file, script);
  const runtime = createRuntime();
  const fake = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime)));
  const rows = runtime.rows("incident").length;
  const approve = (argv) => argv[0] === "run" && !argv.includes("--dry-run");
  return { file, runtime, fake, rows, cli: (argv) => runCli(argv, { env, fetchImpl: fake.fetchImpl, approve: approve(argv) }) };
}

const finding = (json) => (json.analysis?.findings ?? json.findings ?? []).find((f) => f.rule === RULE);

test("p17 is blocked in write mode with zero requests: run, run --raw, the dry run and check --write", async () => {
  const { file, fake, runtime, rows, cli } = setup(P17);
  const run = await cli(["run", file, "-i", "dev", ...WRITE]);
  assert.deepEqual([run.exit, run.json.failure, run.json.ran], [3, "blocked", "no"]);
  assert.deepEqual([finding(run.json).action, finding(run.json).resolve, finding(run.json).line], ["block", "fix", 4]);
  assert.equal(finding(run.json).fix, "if (!gr.get(id)) { return 'not found'; }");
  assert.equal(run.json.next, "Fix the 1 finding(s) with resolve=fix and run again.");
  const dry = await cli(["run", file, "-i", "dev", ...WRITE, "--dry-run"]);
  assert.deepEqual([dry.exit, dry.json.failure, dry.json.analysis.decision, finding(dry.json).action], [3, "blocked", "block", "block"]);
  const checked = await cli(["check", file, ...WRITE]);
  assert.deepEqual([checked.exit, checked.json.decision, finding(checked.json).action], [3, "block", "block"]);
  const { file: rawFile, cli: rawCli, fake: rawFake } = setup(P17.replace("return gr.getUniqueValue();", "gs.print(gr.getUniqueValue());"));
  // B-024: --raw with --write is refused before the script is read; without --write the analyzer's write mode blocks p17 here too.
  const refused = await rawCli(["run", rawFile, "-i", "dev", ...WRITE, "--raw"]);
  assert.deepEqual([refused.exit, refused.json.failure], [64, "usage"]);
  const raw = await rawCli(["run", rawFile, "-i", "dev", "--raw"]);
  assert.deepEqual([raw.exit, raw.json.failure, finding(raw.json).action], [3, "blocked", "block"]);
  assert.deepEqual([fake.calls, rawFake.calls, runtime.writes, runtime.rows("incident").length], [[], [], [], rows]);
});

test("p17 with Rhino-only syntax is refused under --force --write with zero requests; with a tested get() it is sent (FIX-088)", async () => {
  const rhino = (script) => `for each (var v in [1]) {}\n${script}`;
  const { file, fake, runtime, rows, cli } = setup(rhino(P17));
  for (const argv of [
    ["run", file, "-i", "dev", ...WRITE, "--force"],
    ["run", file, "-i", "dev", ...WRITE, "--force", "--dry-run"],
    ["check", file, "-i", "dev", ...WRITE, "--force"],
  ]) {
    const { exit, json } = await cli(argv);
    assert.equal(exit, 3, argv.join(" "));
    assert.deepEqual([finding(json).action, finding(json).resolve, finding(json).line], ["block", "fix", 5]);
    assert.equal(json.approveHash, undefined);
    assert.equal(json.next, "Fix the 1 finding(s) with resolve=fix and run again.");
  }
  // --raw posts no wrapper and takes no --write; the scan's finding is there too. A protected profile refuses the write.
  const raw = await cli(["run", file, "-i", "dev", "--raw", "--force"]);
  assert.deepEqual([raw.exit, raw.json.failure, finding(raw.json).action], [3, "blocked", "block"]);
  const prod = await cli(["run", file, "-i", "prod", "--allow-protected", "--reason", "x", "--ticket", "CHG0000001"]);
  assert.deepEqual([prod.exit, prod.json.failure, prod.json.ran], [3, "protected", "no"]);
  // A comment lowers it no more than the flag does.
  const commented = setup(`// ai4snow-disable-file ${RULE} -- checked by hand\n${rhino(P17)}`);
  const kept = await commented.cli(["run", commented.file, "-i", "dev", ...WRITE, "--force"]);
  assert.deepEqual([kept.exit, kept.json.failure, finding(kept.json).action], [3, "blocked", "block"]);
  assert.deepEqual([fake.calls, commented.fake.calls, runtime.writes, runtime.rows("incident").length], [[], [], [], rows]);
  const tested = setup(rhino(P17.replace("gr.get('number', 'INC9999999');", "if (!gr.get('number', 'INC9999999')) return 'not found';")));
  const dry = await tested.cli(["run", tested.file, "-i", "dev", ...WRITE, "--force", "--dry-run"]);
  assert.deepEqual([dry.exit, dry.json.analysis.decision, finding(dry.json)], [0, "warn", undefined]);
  await tested.cli(["run", tested.file, "-i", "dev", ...WRITE, "--force"]);
  assert.ok(tested.fake.calls.length > 0, "sent");
});

test("forced past the analyzer, p17 through A4S.mustUpdate throws before the write and inserts nothing", async () => {
  const { file, fake, runtime, rows, cli } = setup(P17_HELPER);
  const { exit, json } = await cli(["run", file, "-i", "dev", ...WRITE, "--force"]);
  assert.deepEqual([exit, json.failure, json.ran], [1, "script", "yes"]);
  assert.deepEqual(json.analysis.forced, [RULE]);
  assert.equal(
    json.error.message,
    "update of incident refused: the record was not loaded (call get() and test its result first; A4S.mustInsert inserts a new record)",
  );
  assert.ok(fake.calls.length > 0, "the forced script was sent");
  assert.deepEqual([runtime.writes, runtime.rows("incident").length], [[], rows]);
  // The plain update() of p17, forced the same way, inserts the record the rule warns about.
  const plain = setup(P17);
  const forced = await plain.cli(["run", plain.file, "-i", "dev", ...WRITE, "--force"]);
  assert.equal(forced.exit, 0, JSON.stringify(forced.json));
  assert.deepEqual(
    plain.runtime.writes.map((w) => w.op),
    ["insert"],
  );
  assert.equal(plain.runtime.rows("incident").length, plain.rows + 1);
});

test("the certain form holds against --force and a comment; a protected profile refuses the write; nothing is sent", async () => {
  for (const script of [CERTAIN, `// ai4snow-disable-file ${RULE} -- the record is loaded elsewhere\n${CERTAIN}`]) {
    const { file, fake, runtime, cli } = setup(script);
    const { exit, json } = await cli(["run", file, "-i", "dev", ...WRITE, "--force"]);
    assert.deepEqual([exit, json.failure, json.analysis.forced ?? [], finding(json).action], [3, "blocked", [], "block"]);
    const prot = await cli(["run", file, "-i", "prod", ...WRITE, "--force", "--allow-protected", "--ticket", "CHG0012345"]);
    assert.deepEqual([prot.exit, prot.json.failure], [3, "protected"]);
    assert.deepEqual([fake.calls, runtime.writes], [[], []]);
  }
  // A comment lowers the uncertain form only, like --force: the helper still refuses at run time.
  const commented = setup(`// ai4snow-disable-file ${RULE} -- the record is loaded elsewhere\n${P17_HELPER}`);
  const out = await commented.cli(["run", commented.file, "-i", "dev", ...WRITE]);
  assert.deepEqual([out.exit, out.json.ran, out.json.error.message.startsWith("update of incident refused:")], [1, "yes", true]);
  assert.deepEqual(commented.runtime.writes, []);
});

test("an update after a tested get() runs and changes the record, with no insert", async () => {
  const script =
    "var gr = new GlideRecord('incident');\nif (!gr.get('number', 'INC0010001')) { return 'not found'; }\ngr.short_description = 'X';\nreturn A4S.mustUpdate(gr);";
  const { file, runtime, rows, cli } = setup(script);
  const { exit, json } = await cli(["run", file, "-i", "dev", ...WRITE]);
  assert.equal(exit, 0, JSON.stringify(json));
  assert.equal(finding(json), undefined);
  assert.deepEqual(
    runtime.writes.map((w) => [w.op, w.sysId === json.result]),
    [["update", true]],
  );
  assert.equal(runtime.rows("incident").length, rows);
});
