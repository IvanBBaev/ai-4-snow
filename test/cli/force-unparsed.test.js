// FIX-009: `--force` on a script the analyzer could not parse is accepted only together with
// `--write`, on every profile that is not protected (B-227 refuses it there whatever the flags).
// Only a text scan judged such a script, and it can miss a write, here one a script include makes.
// (One called by its bare name inside `with` it sees since B-036, the last test.) Refused: exit 3 `blocked`, zero requests, and a `next` that names `--write`.
// Accepted: the script goes as a write, with its reason, its approval and its rollback record.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";

const RULE = "ES-RHINO-EXT";
const HIDDEN_WRITE = "new x_acme_app.Cleanup().purgeAll();\nfor each (var v in [1]) {}";
const WRITE = ["--write", "--reason", "close it"];
const FIX = "Fix the 1 finding(s) with resolve=fix and run again.";
const ONLY_WITH_WRITE = "The analyzer could not parse this script, so it may write unseen: --force is accepted only together with --write.";
const RERUN = 'Show the script to the user; only if they approve, rerun with --force --write --reason "<why>"';

function setup(script = HIDDEN_WRITE) {
  const env = testEnv();
  writeInstance(env, "dev");
  writeInstance(env, "prod", { protected: true });
  const file = path.join(tempDir("ai4snow-force-"), "q.js");
  writeFileSync(file, script);
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  return { file, instance, cli: (argv, options = {}) => runCli(argv, { env, fetchImpl: instance.fetchImpl, ...options }) };
}

const findingsOf = (json) => json.analysis?.findings ?? json.findings ?? [];

test("--force alone sends nothing on any path: run, --raw, --verbose, a comment, the dry run and check, with or without a profile", async () => {
  const comment = `// ai4snow-disable-file ${RULE} -- the user said so\n`;
  for (const [name, script, argv, raw] of [
    ["run", HIDDEN_WRITE, ["run", "-i", "dev"]],
    ["run --verbose", HIDDEN_WRITE, ["run", "-i", "dev", "--verbose"]],
    ["run --rollback", HIDDEN_WRITE, ["run", "-i", "dev", "--rollback"]],
    ["run with a comment", comment + HIDDEN_WRITE, ["run", "-i", "dev"]],
    ["run --raw", HIDDEN_WRITE, ["run", "-i", "dev", "--raw"], true],
    ["dry run", HIDDEN_WRITE, ["run", "-i", "dev", "--dry-run"]],
    ["check", HIDDEN_WRITE, ["check", "-i", "dev"]],
    ["check with no -i", HIDDEN_WRITE, ["check"]],
  ]) {
    const { file, instance, cli } = setup(script);
    const { exit, json } = await cli([argv[0], file, ...argv.slice(1), "--force"]);
    assert.equal(exit, 3, name);
    if (argv[0] === "run") assert.deepEqual([json.failure, json.ran], ["blocked", "no"], name);
    else assert.equal(json.decision, "block", name);
    const finding = findingsOf(json).find((f) => f.rule === RULE);
    assert.deepEqual([finding?.action, finding?.resolve], ["block", "fix"], name);
    assert.equal(json.next, `${FIX} ${ONLY_WITH_WRITE} ${RERUN}${raw ? ", without --raw" : ""}.`, name);
    assert.deepEqual(instance.calls, [], `${name}: nothing is sent`);
  }
});

test("without --force, next only says to fix the script; a protected instance names no flag, whatever is given", async () => {
  const { file, instance, cli } = setup();
  for (const argv of [
    ["run", file, "-i", "dev"],
    ["run", file, "-i", "dev", ...WRITE],
  ]) {
    const { exit, json } = await cli(argv);
    assert.equal(exit, 3);
    assert.match(json.next, /Fix the 1 finding\(s\) with resolve=fix and run again\.$/);
  }
  const confirmed = ["--allow-protected", "--reason", "the user confirmed", "--ticket", "CHG0000001"];
  const read = await cli(["run", file, "-i", "prod", "--force", ...confirmed]);
  assert.deepEqual([read.exit, read.json.failure], [3, "blocked"]);
  assert.ok(!read.json.next.includes("--"), read.json.next);
  const write = await cli(["run", file, "-i", "prod", "--force", "--write", ...confirmed]);
  assert.deepEqual([write.exit, write.json.failure, write.json.needsUserConfirmation], [3, "protected", false]);
  assert.deepEqual(instance.calls, []);
});

test("--force --write runs it on an unprotected profile, as a write: the dry run says so, and it waits for its approval", async () => {
  const { file, instance, cli } = setup();
  const argv = ["run", file, "-i", "dev", "--force", ...WRITE];
  const dry = await cli([...argv, "--dry-run", "--verbose"]);
  assert.deepEqual([dry.exit, dry.json.mode, dry.json.target.rollback, dry.json.analysis.forced], [0, "write", true, [RULE]]);
  assert.match(dry.json.approveHash, /\S/);
  assert.ok(!findingsOf(dry.json).some((f) => f.rule === "META-UNUSED-WRITE"), "nothing says to drop --write");
  const unapproved = await cli(argv);
  assert.deepEqual([unapproved.exit, unapproved.json.precondition?.kind, unapproved.json.needsUserConfirmation], [3, "approval", true]);
  assert.deepEqual(instance.calls, []);
  const { exit, json } = await cli(argv, { approve: true });
  assert.deepEqual([exit, json.ok, json.ran], [0, true, "yes"]);
  assert.deepEqual(json.analysis.forced, [RULE]);
  assert.ok(instance.calls.length > 0, "the script was sent");
});

test("a script with a write the scan sees: next names --force with the write's own flags once", async () => {
  const { file, instance, cli } = setup("var gr = new GlideRecord('incident');\nif (gr.get('abc')) gr.deleteRecord();\nfor each (var v in [1]) {}");
  const { exit, json } = await cli(["run", file, "-i", "dev", "--force"]);
  assert.equal(exit, 3);
  assert.equal(
    json.next,
    `${FIX} ${ONLY_WITH_WRITE} This script writes data or calls out. Show it to the user; only if they approve, rerun with --force --write --reason "<why>".`,
  );
  assert.deepEqual(instance.calls, []);
  const sent = await cli(["run", file, "-i", "dev", "--force", ...WRITE], { approve: true });
  assert.deepEqual([sent.exit, sent.json.ran], [0, "yes"]);
});

test("a read-only script the analyzer failed on: the finding and next say to report it, and name no flag", async () => {
  const { file, instance, cli } = setup(`var kgfix = {};\nkgfix${".k".repeat(4000)};\nreturn 1;`);
  const { exit, json } = await cli(["run", file, "-i", "dev", "--force"]);
  assert.deepEqual([exit, json.failure, json.message], [3, "blocked", "Not sent: the analyzer failed on the script."]);
  const finding = findingsOf(json).find((f) => f.rule === "ANALYZER-INTERNAL");
  assert.equal(finding.unlock, undefined);
  assert.match(
    finding.message,
    /so it could not check the script against the never list, and no flag sends it\. This is a bug in ai-4-snow, not in the script\.$/,
  );
  assert.ok(!json.next.includes("--") && json.next.includes("Report the failure to the user"), json.next);
  assert.deepEqual(instance.calls, []);
});

// FIX-112: the walk did not complete, so the never list cannot be excluded: a script that writes is
// not sent either, with --force --write or under --raw, and next names no flag.
test("an analyzer failure on a script that writes, with or without --raw: no flag sends it, and next names none", async () => {
  for (const flags of [["--force"], ["--force", "--raw"], ["--force", ...WRITE]]) {
    const { file, instance, cli } = setup(
      `var kgfix = {};\nkgfix${".k".repeat(4000)};\nvar gr = new GlideRecord('incident');\ngr.get('abc');\ngr.deleteRecord();`,
    );
    const { exit, json } = await cli(["run", file, "-i", "dev", ...flags], { approve: true });
    assert.deepEqual([exit, json.failure, json.ran], [3, "blocked", "no"], flags.join(" "));
    assert.match(json.message, /the analyzer failed on the script\.$/, flags.join(" "));
    const finding = findingsOf(json).find((f) => f.rule === "ANALYZER-INTERNAL");
    assert.deepEqual([finding?.action, finding?.resolve, finding?.unlock], ["block", "none", undefined], flags.join(" "));
    assert.ok(!json.next.includes("--") && json.next.includes("Report the failure to the user"), json.next);
    assert.deepEqual(instance.calls, [], flags.join(" "));
  }
});

// FIX-112 review round 1: beside a text scan that failed, --force alone gets no advice to add --write.
test("a Rhino-only script whose text scan failed, with --force: next names no flag, and nothing is sent", async () => {
  const { file, instance, cli } = setup(
    `for each (var x in [1]) {}\nvar gr = new GlideRecord(${"(".repeat(60_000)}'incident'${")".repeat(60_000)});\ngr.addQuery('active', false);\ngr.deleteMultiple();`,
  );
  const { exit, json } = await cli(["run", file, "-i", "dev", "--force"], { approve: true });
  assert.deepEqual([exit, json.failure, json.ran], [3, "blocked", "no"]);
  const internal = findingsOf(json).find((f) => f.rule === "ANALYZER-INTERNAL");
  assert.deepEqual([internal?.action, internal?.resolve, internal?.unlock], ["block", "none", undefined]);
  assert.ok(findingsOf(json).some((f) => f.rule === "ES-RHINO-EXT"));
  assert.ok(!json.next.includes("--") && json.next.includes("Report the failure to the user"), json.next);
  assert.deepEqual(instance.calls, []);
});

test("a parsed script is forced as before, with no --write", async () => {
  const { file, instance, cli } = setup("let n = 1;\nreturn n;");
  const blocked = await cli(["run", file, "-i", "dev"]);
  assert.deepEqual([blocked.exit, findingsOf(blocked.json)[0]?.rule], [3, "ES-LEVEL"]);
  assert.deepEqual(instance.calls, []);
  const forced = await cli(["run", file, "-i", "dev", "--force"]);
  assert.deepEqual([forced.exit, forced.json.ran, forced.json.analysis.forced], [0, "yes", ["ES-LEVEL"]]);
});

test("a record's method called by its bare name inside `with`: the scan sees the write, which it cannot tie, so no flag sends it (B-036, FIX-159)", async () => {
  const { file, instance, cli } = setup(
    "var gr = new GlideRecord('incident');\ngr.get('abc');\nwith (gr) {\n  setValue('state', 7);\n  update();\n}\nfor each (var v in [1]) {}",
  );
  const argv = ["run", file, "-i", "dev", "--force", ...WRITE];
  const { exit, json } = await cli(argv);
  assert.deepEqual([exit, json.failure, json.ran], [3, "blocked", "no"]);
  const finding = findingsOf(json).find((f) => f.rule === "WRITE-UNRESOLVED-TABLE");
  assert.deepEqual([finding?.action, finding?.line, finding?.resolve, finding?.unlock], ["block", 5, "none", undefined]);
  assert.match(json.next, /^The script does not parse, so the text scan cannot tell which table it writes, and no flag sends it\./);
  assert.ok(!json.next.includes("--allow"), json.next);
  // `with` is a form of EXEC-UNMODELED's class too (FIX-152), beside the write no flag sends.
  assert.ok(
    findingsOf(json).some((f) => f.rule === "EXEC-UNMODELED"),
    findingsOf(json)
      .map((f) => f.rule)
      .join(", "),
  );
  assert.deepEqual(instance.calls, []);
  // The scan reads no table of the run's parameters: the allow sends nothing (FIX-159), with EXEC-UNMODELED's too (FIX-152).
  const refused = await cli([...argv, "--allow", "EXEC-UNMODELED", "--allow", "WRITE-UNRESOLVED-TABLE"], { approve: true });
  assert.deepEqual([refused.exit, refused.json.failure, refused.json.ran], [3, "blocked", "no"]);
  assert.deepEqual(instance.calls, []);
});
