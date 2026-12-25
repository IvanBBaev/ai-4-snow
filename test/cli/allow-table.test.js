// B-260 at the command line: `--allow RULE:table`, repeated, one approval for each rule and table.
// `run`, `check`, the dry run and the attempt guard judge the same way, and the flags `next` prints
// work when they are pasted. A refusal sends no request.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { readHistory } from "../../build/history.js";
import { dataDir, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";

const RULE = "WRITE-SECURITY-TABLE";
const ACL = `${RULE}:sys_security_acl`;
const ROLE = `${RULE}:sys_user_role`;
const update = (table) =>
  `var ${table} = new GlideRecord('${table}');\nif (${table}.get('abc')) { ${table}.setValue('description', 'x'); ${table}.update(); }\n`;
const SCRIPT = `${update("sys_security_acl")}${update("sys_user_role")}return 1;`;
const WRITE = ["--write", "--reason", "the user asked for it"];
const allow = (...entries) => entries.flatMap((entry) => ["--allow", entry]);

function setup(script = SCRIPT) {
  const env = testEnv();
  writeInstance(env, "dev");
  const file = path.join(tempDir("ai4snow-allow-table-"), "s.js");
  writeFileSync(file, script);
  /** `flags` after the script; `approve` sends a write as the user approved its dry run (B-931). */
  const cli = async (command, flags, options = {}) => {
    const instance = fakeFetch(scriptsBackground(scriptResult(1)));
    return { ...(await runCli([command, file, "-i", "dev", ...flags], { env, fetchImpl: instance.fetchImpl, ...options })), instance };
  };
  return { env, file, cli };
}

const blockedOf = ({ json }) =>
  json.analysis.findings
    .filter((f) => f.action === "block")
    .map((f) => f.unlock)
    .sort();
const unusedOf = ({ json }) => json.analysis.findings.filter((f) => f.rule === "META-UNUSED-ALLOW").map((f) => f.action);

test("two tables under one rule need two --allow; one alone or the bare rule leaves the rest blocked, on run, check and the dry run", async () => {
  for (const [entries, left, unused] of [
    [[], [ACL, ROLE], []],
    [[RULE], [ACL, ROLE], ["warn"]],
    [[ACL], [ROLE], []],
    [[ROLE], [ACL], []],
  ])
    for (const [command, more] of [
      ["run", []],
      ["run", ["--dry-run"]],
      ["run", ["--force"]],
      ["check", []],
    ]) {
      const label = `${command} ${more.join(" ")} ${entries.join(" ")}`;
      const out = await setup().cli(command, [...WRITE, ...allow(...entries), ...more]);
      assert.equal(out.exit, 3, label);
      assert.deepEqual(
        blockedOf(out),
        left.map((entry) => `--allow ${entry}`),
        label,
      );
      assert.deepEqual(unusedOf(out), unused, label);
      assert.deepEqual(out.instance.calls, [], label);
    }
});

test("the flags `next` prints, pasted after the same command, pass check and send the run", async () => {
  const { cli, env } = setup();
  const { json } = await cli("check", WRITE);
  assert.match(json.next, new RegExp(`--allow ${ACL} --allow ${ROLE}`));
  const pasted = json.next.match(/--allow \S+/g).flatMap((flag) => flag.replace(/\.$/, "").split(" "));
  assert.deepEqual(pasted, allow(ACL, ROLE));
  assert.equal((await cli("check", [...WRITE, ...pasted])).exit, 0);
  const sent = await cli("run", [...WRITE, ...pasted], { approve: true });
  assert.deepEqual([sent.exit, sent.json.ran], [0, "yes"]);
  assert.equal(sent.instance.calls.filter((c) => c.key === "POST sys.scripts.do").length, 1);
  assert.deepEqual([...readHistory("dev", dataDir(env))[0].started.flags.policy.allowed].sort(), [ACL, ROLE]);
});

test("a query script on a second table stays blocked by check and the dry run, and `next` names both approvals", async () => {
  const script =
    "var a = new GlideRecord('x_acme_one');\na.addEncodedQuery('x=javascript:new Foo().bar()');\na.query();\n" +
    "var o = {};\no.q = 'x=javascript:';\no.q += 'new Bar().go()';\n" +
    "var b = new GlideRecord('x_acme_two');\nb.addEncodedQuery(o.q);\nb.query();\nreturn 1;";
  const { cli } = setup(script);
  const one = "EXEC-QUERY-SCRIPT:x_acme_one";
  for (const [command, more] of [
    ["check", []],
    ["run", ["--dry-run"]],
  ]) {
    const half = await cli(command, [...WRITE, ...allow(one), ...more]);
    assert.equal(half.exit, 3, command);
    assert.deepEqual(blockedOf(half), ["--allow EXEC-QUERY-SCRIPT"], command);
    assert.deepEqual(half.json.next.match(/--allow [^\s.]+/g), ["--allow EXEC-QUERY-SCRIPT"], command);
    const open = await cli(command, [...WRITE, ...more]);
    assert.deepEqual(open.json.next.match(/--allow [^\s.]+/g), ["--allow EXEC-QUERY-SCRIPT", `--allow ${one}`], command);
    assert.equal((await cli(command, [...WRITE, ...allow("EXEC-QUERY-SCRIPT", one), ...more])).exit, 0, command);
    assert.deepEqual(half.instance.calls, [], command);
  }
});

test("an --allow given twice, a comma list, a bad table and an unknown rule exit 64 and send nothing", async () => {
  const { cli } = setup();
  for (const [entries, why] of [
    [[ACL, ROLE, ACL], /given twice/],
    [[RULE, RULE], /given twice/],
    [[`${ACL},${ROLE}`], /one rule for each --allow/],
    [[`${RULE}:`], /not a table name in lower case/],
    [[`${RULE}:Sys_User_Role`], /not a table name in lower case/],
    [[` ${ACL}`], /not a rule ID/],
    [[""], /not a rule ID/],
    [["WRITE-NOTHING:sys_user_role"], /unknown rule ID/],
    [["NEVER-CONTROL:sys_user_role"], /no flag unlocks it/],
  ])
    for (const command of ["run", "check"]) {
      const out = await cli(command, [...WRITE, ...allow(...entries)]);
      assert.deepEqual([out.exit, out.json.failure, out.instance.calls], [64, "usage", []], `${command} ${entries.join(" ")}`);
      assert.match(out.json.message, why, entries.join(" "));
    }
});

test("the attempt guard counts a partly approved run as a blocked attempt, and both approvals reset it", async () => {
  const { cli } = setup();
  const attempt = async (...entries) => (await cli("run", [...WRITE, ...allow(...entries)], { approve: true })).json;
  assert.equal((await attempt()).attempt, 1);
  assert.equal((await attempt(ACL)).attempt, 2);
  const third = await attempt(RULE);
  assert.deepEqual([third.attempt, third.stopRetrying], [3, true]);
  assert.match(third.next, /^STOP: the analyzer blocked 3 attempts in a row \(rules: WRITE-SECURITY-TABLE\)/);
  assert.equal((await attempt(ACL, ROLE)).ran, "yes");
  assert.equal((await attempt(ROLE)).attempt, 1, "a pass resets the counter");
});
