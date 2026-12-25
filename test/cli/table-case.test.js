// FIX-096: a write to a security table spelled in capitals is refused as the lower-case name's is:
// exit 3, ran "no" and zero requests, on an unprotected and a protected profile, whatever of
// `--write`, `--force`, `--raw` and a suppression comment is given; `check` and the dry run say so
// too. Only `--allow` of the rule unlocks it, off a protected profile; a grant (sys_user_has_role) is
// on the never list too, in capitals as well, so no flag unlocks that one (B-946).
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";

const RULE = "WRITE-SECURITY-TABLE";
const body = (table) => `var gr = new GlideRecord('${table}');\ngr.initialize();\ngr.setValue('x_kg_note', 'x');\ngr.insert();\nreturn 1;`;
const WRITE = ["--write", "--reason", "x"];

async function cli(argv, script, { isProtected = false, approve = false } = {}) {
  const env = testEnv();
  writeInstance(env, "inst", { protected: isProtected });
  const file = path.join(tempDir("ai4snow-table-case-"), "q.js");
  writeFileSync(file, script);
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const out = await runCli([argv[0], file, "-i", "inst", ...argv.slice(1)], { env, fetchImpl: instance.fetchImpl, approve });
  return { ...out, instance };
}

const FLAGS = [[], WRITE, [...WRITE, "--force"], [...WRITE, "--dry-run"]];
// `--raw` is a usage error on a protected profile, and the confirmation flags count there only.
const RAW = [["--raw"], ["--force", "--raw"]];
const CONFIRMED = [["--allow-protected", "--reason", "the user confirmed", "--ticket", "CHG0000001"]];

for (const isProtected of [false, true]) {
  test(`run refuses a write to SYS_USER_HAS_ROLE as one to sys_user_has_role, protected: ${isProtected}`, async () => {
    for (const flags of [...FLAGS, ...(isProtected ? CONFIRMED : RAW)]) {
      for (const comment of ["", `// ai4snow-disable-next-line ${RULE}\n`]) {
        const said = [];
        for (const table of ["sys_user_has_role", "SYS_USER_HAS_ROLE"]) {
          const script = body(table).replace("gr.insert();", `${comment}gr.insert();`);
          const out = await cli(["run", ...flags], script, { isProtected });
          const at = `${table} ${flags.join(" ")} ${comment}`;
          assert.equal(out.instance.calls.length, 0, at);
          assert.ok(
            out.json.analysis.findings.some((f) => f.rule === RULE && f.action === "block"),
            at,
          );
          said.push([out.exit, out.json.ok, out.json.failure, out.json.ran, out.json.analysis.decision]);
        }
        assert.deepEqual(said[1], said[0], flags.join(" "));
      }
    }
  });
}

test("check reports the rule for the name in capitals, and --allow unlocks it off a protected profile only", async () => {
  const checked = await cli(["check"], body("SYS_USER_ROLE_CONTAINS"));
  assert.ok((checked.json.analysis ?? checked.json).findings.some((f) => f.rule === RULE && f.action === "block"));
  const allow = (table) => [...WRITE, "--allow", `${RULE}:${table}`];
  const sent = await cli(["run", ...allow("sys_user_role_contains")], body("SYS_USER_ROLE_CONTAINS"), { approve: true });
  assert.equal(sent.exit, 0, JSON.stringify(sent.json));
  const granted = await cli(["run", ...allow("sys_user_has_role")], body("SYS_USER_HAS_ROLE"), { approve: true });
  assert.deepEqual([granted.exit, granted.json.failure, granted.instance.calls.length], [3, "blocked", 0]);
  assert.ok(granted.json.analysis.findings.some((f) => f.rule === "NEVER-GRANT" && f.action === "block"));
  const refused = await cli(["run", ...allow("sys_user_role_contains")], body("SYS_USER_ROLE_CONTAINS"), { isProtected: true });
  assert.deepEqual([refused.exit, refused.json.failure, refused.instance.calls.length], [3, "protected", 0]);
});
