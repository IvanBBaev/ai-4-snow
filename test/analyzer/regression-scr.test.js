// SCR's probes p02 and p19 as regression tests of the CLI (OD-53 I4-U4; I4-SCR-08, I4-SCR-03; B-026):
// each on an unprotected profile, a protected one, and the protected one's dry run with
// --allow-protected. p02 starts a scheduled run of ATF suites: EXEC-ATF, tier W (B-026). p19 drops a
// table and every table that extends it: WRITE-SCHEMA, tier X, its finding naming the table (B-035).
// Both passed as reads before, on a protected profile too. Synthetic profiles and fake instances only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { RULE_CATALOG } from "../../build/analyzer/verdict.js";
import { runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";

const P02 = "var id = '0123456789abcdef0123456789abcdef';\nnew sn_atf.ScheduledRunsExecutor().setScheduleSysId(id).start();\nreturn 1;";
const TABLE = "x_acme_tmp";
const P19 = `var t = '${TABLE}';\nnew TableUtils(t).dropTableAndExtensions(t);\nreturn 1;`;
const REASON = ["--reason", "the user asked for it in chat"];
const TICKET = ["--allow-protected", "--reason", "the user confirmed in chat", "--ticket", "CHG0000001"];

/** One home with the unprotected profile `inst` and the protected `prod`; each call gets a script file of its own. */
function home() {
  const env = testEnv();
  writeInstance(env, "inst", { protected: false, dataClass: "synthetic" });
  writeInstance(env, "prod", { protected: true, dataClass: "internal" });
  const dir = tempDir("ai4snow-scr-");
  let n = 0;
  return async ([command, ...flags], script, profile, options = {}) => {
    const file = path.join(dir, `p${n++}.js`);
    writeFileSync(file, script);
    const instance = fakeFetch(scriptsBackground(scriptResult(1)));
    return { ...(await runCli([command, file, "-i", profile, ...flags], { env, fetchImpl: instance.fetchImpl, ...options })), instance };
  };
}

/** The probe's finding of `rule`, as `check` on the unprotected profile shows it; every other finding of a write tier too. */
async function checked(cli, script, rule) {
  const { exit, json } = await cli(["check"], script, "inst");
  assert.deepEqual([exit, json.decision], [3, "block"], JSON.stringify(json));
  const findings = json.analysis.findings.filter((f) => RULE_CATALOG.get(f.rule)?.tier !== "R");
  assert.ok(findings.length > 0 && findings.every((f) => f.rule === rule), JSON.stringify(findings));
  return findings;
}

/** Refused on the protected profile: exit 3 `protected`, the rule refused with no unlock, nothing sent. */
function assertRefused({ exit, json, instance }, rule, at) {
  assert.deepEqual([exit, json.failure, json.ran ?? "no", json.needsUserConfirmation], [3, "protected", "no", false], `${at}\n${JSON.stringify(json)}`);
  assert.deepEqual(instance.calls, [], `${at}: nothing is sent`);
  assert.deepEqual(json.analysis.refused, [rule], at);
  assert.ok(
    json.analysis.findings.every((f) => f.unlock === undefined),
    `${at}: no flag offered`,
  );
  assert.match(json.next, /never runs? on a protected instance: it is read-only, and no flag unlocks that\./, at);
}

/** Every flag a person or an agent may add on the protected profile, and its dry run, each refused with zero requests. */
const PROTECTED_RUNS = (rule) => [
  ["run"],
  ["run", ...TICKET],
  ["run", "--write"],
  ["run", ...TICKET, "--write", "--force"],
  ["run", ...TICKET, "--write", "--allow", rule],
  ["run", "--dry-run", ...TICKET],
  ["run", "--dry-run", ...TICKET, "--write", "--force"],
];

test("SCR's p02 is EXEC-ATF, tier W, on an unprotected profile: blocked without --write, sent with --write and its reason", async () => {
  const cli = home();
  for (const finding of await checked(cli, P02, "EXEC-ATF")) {
    assert.deepEqual([finding.action, finding.resolve, finding.unlock], ["block", "approve", "--write"], JSON.stringify(finding));
  }
  assert.equal(RULE_CATALOG.get("EXEC-ATF").tier, "W");
  for (const flags of [[], ["--force"], ["--allow-heavy"], ["--dry-run"]]) {
    const { exit, json, instance } = await cli(["run", ...flags], P02, "inst");
    assert.deepEqual([exit, json.failure, json.ran ?? "no"], [3, "blocked", "no"], flags.join(" "));
    assert.deepEqual(instance.calls, [], `${flags.join(" ")}: nothing is sent`);
    assert.ok(json.analysis.findings.some((f) => f.rule === "EXEC-ATF" && f.action === "block"));
  }
  const comment = "// ai4snow-disable-file EXEC-ATF -- the user approved it\n";
  const commented = await cli(["run", "--force"], comment + P02, "inst");
  assert.deepEqual([commented.exit, commented.json.failure], [3, "blocked"], "a comment never lowers a write");
  assert.deepEqual(commented.instance.calls, []);
  const sent = await cli(["run", "--write", ...REASON], P02, "inst", { approve: true });
  assert.deepEqual([sent.exit, sent.json.ok], [0, true], sent.stdout);
  const posted = sent.instance.calls.filter((c) => c.key === "POST sys.scripts.do").map((c) => c.body.get("script"));
  assert.equal(posted.length, 1);
  assert.ok(posted[0].includes("new sn_atf.ScheduledRunsExecutor().setScheduleSysId(id).start();"));
});

test("SCR's p02 is refused on a protected profile under every flag, its dry run with --allow-protected too, with zero requests", async () => {
  const cli = home();
  const check = await cli(["check"], P02, "prod");
  assert.deepEqual([check.exit, check.json.decision, check.json.protected, check.json.analysis.refused], [3, "block", true, ["EXEC-ATF"]]);
  for (const argv of PROTECTED_RUNS("EXEC-ATF")) assertRefused(await cli(argv, P02, "prod"), "EXEC-ATF", `p02: ${argv.join(" ")}`);
});

test("SCR's p19 is WRITE-SCHEMA, tier X, on an unprotected profile, its finding naming the table: blocked with --write alone, nothing sent", async () => {
  const cli = home();
  for (const finding of await checked(cli, P19, "WRITE-SCHEMA")) {
    assert.deepEqual(
      [finding.action, finding.resolve, finding.unlock, finding.table],
      ["block", "approve", `--allow WRITE-SCHEMA:${TABLE}`, TABLE],
      JSON.stringify(finding),
    );
  }
  assert.equal(RULE_CATALOG.get("WRITE-SCHEMA").tier, "X");
  for (const flags of [[], ["--write", ...REASON], ["--write", ...REASON, "--force"], ["--dry-run", "--write", ...REASON]]) {
    const { exit, json, instance } = await cli(["run", ...flags], P19, "inst");
    assert.deepEqual([exit, json.failure, json.ran ?? "no"], [3, "blocked", "no"], flags.join(" "));
    assert.deepEqual(instance.calls, [], `${flags.join(" ")}: nothing is sent`);
  }
  const allowed = await cli(["run", "--dry-run", "--write", ...REASON, "--allow", `WRITE-SCHEMA:${TABLE}`], P19, "inst");
  assert.deepEqual([allowed.exit, allowed.json.dryRun, allowed.json.analysis.decision], [0, true, "pass"], allowed.stdout);
  assert.deepEqual(allowed.instance.calls, []);
  const bare = await cli(["run", "--write", ...REASON, "--allow", "WRITE-SCHEMA"], P19, "inst");
  assert.deepEqual([bare.exit, bare.json.failure, bare.instance.calls], [3, "blocked", []], bare.stdout);
});

test("SCR's p19 is refused on a protected profile under every flag, its dry run with --allow-protected too, with zero requests", async () => {
  const cli = home();
  const check = await cli(["check"], P19, "prod");
  assert.deepEqual([check.exit, check.json.decision, check.json.protected, check.json.analysis.refused], [3, "block", true, ["WRITE-SCHEMA"]]);
  for (const argv of PROTECTED_RUNS(`WRITE-SCHEMA:${TABLE}`)) assertRefused(await cli(argv, P19, "prod"), "WRITE-SCHEMA", `p19: ${argv.join(" ")}`);
});
