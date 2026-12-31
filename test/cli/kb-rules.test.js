// B-315: the analyzer's KB rules are the schema preflight of `check` and `run`. They use the
// knowledge build of the selected instance only (B-302), warn by default, refuse with --write
// (exit 3), and are only information while the knowledge is stale, except on a protected instance.
// B-613, B-253: the names they flag are checked on the instance before the script's first line.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { writeKnowledge } from "../../build/knowledge/store.js";
import { dataDir, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { knowledgeFixture, plausible } from "../support/knowledge.mjs";
import { tempDir } from "../support/tmp.mjs";

const MINI = plausible(JSON.parse(readFileSync(new URL("../analyzer/kb-mini/extracted.json", import.meta.url), "utf8")));
// kb-mini as the knowledge of the fake Glide runtime: its live marker then agrees with the build.
const SEED = JSON.parse(readFileSync(new URL("../../eval/fake-glide/seed.json", import.meta.url), "utf8")).properties;
const FAKE_KB = { ...MINI, info: { ...MINI.info, instanceName: SEED.instance_name, build: SEED["glide.buildtag"] } };
const TAKEN = Date.parse("2026-01-01T00:00:00.000Z");
const DAY = 86_400_000;
const READ = "var gr = new GlideRecord('incident');\ngr.addQuery('u_missing', 'x');\ngr.setLimit(5);\ngr.query();\nreturn gr.getRowCount();\n";
const WRITE = "var gr = new GlideRecord('incident');\nif (!gr.get('number', 'INC0010001')) return null;\ngr.u_missing = 'x';\ngr.update();\n";

function setup({ protected: isProtected = false, stale = false, extracted = MINI } = {}) {
  const env = testEnv();
  writeInstance(env, "dev", { protected: isProtected });
  const build = writeKnowledge("dev", "dev1.service-now.com", extracted, 1, dataDir(env), { now: () => new Date(TAKEN) }).buildId;
  // Stale by contradiction (OD-16): a later run reported another build tag than the knowledge's.
  if (stale)
    writeFileSync(
      path.join(dataDir(env), "knowledge", "dev", "live.json"),
      JSON.stringify({ format: 1, at: new Date(TAKEN + DAY).toISOString(), host: "dev1.service-now.com", build: "glide-upgraded" }),
    );
  return { env, build };
}

const kbFinding = (json) => json.analysis.findings.find((f) => f.rule.startsWith("KB-") && f.rule !== "KB-STALE");

/** The script as an agent passes it: a file in the working folder's .ai4snow/, whose findings keep their suggestions (OD-37). */
function scratch(text) {
  const work = tempDir("ai4snow-work-");
  mkdirSync(path.join(work, ".ai4snow"));
  writeFileSync(path.join(work, ".ai4snow", "q.js"), text);
  return { file: ".ai4snow/q.js", cwd: () => work };
}

test("check -i: incident.u_missing is a KB-UNKNOWN-FIELD warning with a did-you-mean, judged against the instance's build", async () => {
  const { env, build } = setup();
  const { file, cwd } = scratch(READ);
  const { exit, json } = await runCli(["check", file, "-i", "dev"], { env, cwd, now: () => TAKEN + DAY });
  assert.equal(exit, 0);
  assert.equal(json.decision, "warn");
  const f = kbFinding(json);
  assert.deepEqual([f.rule, f.action, f.line, f.suggestions], ["KB-UNKNOWN-FIELD", "warn", 2, ["u_missing_ci"]]);
  assert.deepEqual(json.analysis.knowledge, { build, stale: false });
});

test("a KB finding on a secret-named field keeps its explanation; only secret values are masked (B-251)", async () => {
  const { env } = setup();
  const stdin = "var gr = new GlideRecord('incident');\ngr.setLimit(1);\ngr.query();\nreturn gr.next() ? gr.u_api_token.nil() : null;\n";
  const { json } = await runCli(["check", "-", "-i", "dev"], { env, stdin, now: () => TAKEN + DAY });
  const f = kbFinding(json);
  assert.equal(f.rule, "KB-UNKNOWN-FIELD");
  assert.match(f.message, /^gr\.u_api_token: incident has no field 'u_api_token'/);
  assert.doesNotMatch(f.message, /REDACTED/);
});

/** Every entry under `dirs` but .ai4snow/, with each file's size and modification time. */
function tree(...dirs) {
  const out = {};
  for (const dir of dirs) {
    for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      const file = path.join(entry.parentPath ?? entry.path, entry.name);
      if (path.relative(dir, file).split(path.sep)[0] === ".ai4snow") continue;
      const stat = statSync(file);
      out[file] = entry.isDirectory() ? "folder" : `${stat.size} bytes, ${stat.mtimeMs}`;
    }
  }
  return out;
}

test("check of an .ai4snow/ script, which may be auto-approved, makes no request and writes nothing outside .ai4snow/, not even a knowledge cache (R-09, OD-37)", async () => {
  for (const layout of ["build", "flat"]) {
    const { env } = setup();
    const knowledge = path.join(dataDir(env), "knowledge", "dev");
    const [id] = readdirSync(path.join(knowledge, "builds"));
    const build = path.join(knowledge, "builds", id);
    // Without index.db and the row indexes, other readers write the row indexes into the build.
    for (const name of readdirSync(build)) if (/^index\.db$|\.idx\.json$/.test(name)) rmSync(path.join(build, name));
    if (layout === "flat") {
      // The layout of an older version, which other readers move into a build on the first read.
      for (const name of readdirSync(build)) renameSync(path.join(build, name), path.join(knowledge, name));
      rmSync(path.join(knowledge, "builds"), { recursive: true });
      rmSync(path.join(knowledge, "current.txt"));
    }
    const work = tempDir("ai4snow-work-");
    mkdirSync(path.join(work, ".ai4snow"));
    writeFileSync(path.join(work, ".ai4snow", "q.js"), READ);
    const before = tree(env.AI4SNOW_HOME, work);
    const requests = [];
    const fetchImpl = (...request) => {
      requests.push(request);
      throw new Error("check made a request");
    };
    const { exit, json } = await runCli(["check", ".ai4snow/q.js", "-i", "dev"], { env, cwd: () => work, fetchImpl, now: () => TAKEN + DAY });
    assert.equal(exit, 0, layout);
    assert.equal(kbFinding(json).rule, "KB-UNKNOWN-FIELD", `${layout}: the knowledge is read`);
    assert.deepEqual(requests, [], layout);
    assert.deepEqual(tree(env.AI4SNOW_HOME, work), before, `${layout}: nothing is written outside .ai4snow/`);
  }
});

test("with --write a KB unknown field refuses the script: check and run exit 3 and nothing is sent", async () => {
  const { env } = setup();
  const checked = await runCli(["check", "-", "-i", "dev", "--write", "--reason", "fix data"], { env, stdin: WRITE, now: () => TAKEN + DAY });
  assert.equal(checked.exit, 3);
  assert.equal(kbFinding(checked.json).action, "block");
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const { exit, json } = await runCli(["run", "-", "-i", "dev", "--write", "--reason", "fix data"], {
    env,
    stdin: WRITE,
    fetchImpl: instance.fetchImpl,
    now: () => TAKEN + DAY,
  });
  assert.equal(exit, 3);
  assert.equal(json.failure, "blocked");
  assert.match(json.next, /^Fix the 1 finding\(s\) with resolve=fix/);
  assert.equal(kbFinding(json).rule, "KB-UNKNOWN-FIELD");
  assert.equal(instance.calls.length, 0);
});

test("a read-only run with a KB warning is sent and reports the warning", async () => {
  const { env, build } = setup();
  const instance = fakeFetch(scriptsBackground(scriptResult(3)));
  const { exit, json } = await runCli(["run", "-", "-i", "dev"], { env, stdin: READ, fetchImpl: instance.fetchImpl, now: () => TAKEN + DAY });
  assert.equal(exit, 0);
  assert.equal(kbFinding(json).rule, "KB-UNKNOWN-FIELD");
  assert.deepEqual(json.analysis.knowledge, { build, stale: false });
});

test("run --kb judges the script against the current build, also when the named one was replaced (B-330)", async () => {
  const { env, build } = setup();
  const withField = {
    ...MINI,
    datasets: { ...MINI.datasets, fields: [...MINI.datasets.fields, ["incident", "u_missing", "Missing", "string", "", "40", "0", "0", "1", "0", "global"]] },
  };
  const current = writeKnowledge("dev", "dev1.service-now.com", withField, 1, dataDir(env), { now: () => new Date(TAKEN + DAY) }).buildId;
  const now = () => TAKEN + 2 * DAY;
  const checked = await runCli(["check", "-", "-i", "dev"], { env, stdin: READ, now });
  assert.deepEqual([checked.json.analysis.knowledge.build, kbFinding(checked.json)], [current, undefined]);
  // Without its limit the read keeps a PERF warning: `run` leaves `analysis` out when nothing is found.
  const { exit, json } = await runCli(["run", "-", "-i", "dev", "--kb", build], {
    env,
    stdin: READ.replace("gr.setLimit(5);\n", ""),
    fetchImpl: fakeFetch(scriptsBackground(scriptResult(3))).fetchImpl,
    now,
  });
  assert.equal(exit, 0);
  assert.deepEqual([json.analysis.knowledge.build, kbFinding(json)], [current, undefined]);
  assert.deepEqual(json.kb.changed, { datasets: ["fields"], tables: ["incident"] });
});

test("each instance's own knowledge decides: the field of acme-dev is unknown on acme-prod", async () => {
  const env = testEnv();
  for (const name of ["acme-dev", "acme-prod"]) {
    writeInstance(env, name, { host: `${name}.service-now.com` });
    writeKnowledge(name, `${name}.service-now.com`, knowledgeFixture(name), 1, dataDir(env));
  }
  const script = "var o = new GlideRecord('x_acme_wo_order');\no.addNotNullQuery('u_vendor_ref');\no.setLimit(5);\no.query();\nreturn o.getRowCount();\n";
  const dev = await runCli(["check", "-", "-i", "acme-dev"], { env, stdin: script });
  assert.equal(dev.json.analysis.findings.filter((f) => f.rule.startsWith("KB-")).length, 0);
  const prod = await runCli(["check", "-", "-i", "acme-prod"], { env, stdin: script });
  assert.equal(kbFinding(prod.json).rule, "KB-UNKNOWN-FIELD");
  assert.match(kbFinding(prod.json).message, /x_acme_wo_order has no field 'u_vendor_ref'/);
});

test("knowledge of another host than the profile now points to is not used, and without -i check has no KB rules", async () => {
  const { env } = setup();
  writeInstance(env, "dev", { host: "dev2.service-now.com" });
  const moved = await runCli(["check", "-", "-i", "dev"], { env, stdin: READ });
  assert.equal(moved.exit, 0);
  assert.equal(moved.json.analysis.knowledge, undefined);
  assert.equal(kbFinding(moved.json), undefined);
  const none = await runCli(["check", "-"], { env, stdin: READ });
  assert.equal(none.json.analysis.knowledge, undefined);
});

test("stale knowledge turns KB findings into information, except on a protected instance", async () => {
  const later = () => TAKEN + 2 * DAY;
  const open = setup({ stale: true });
  const stale = await runCli(["check", "-", "-i", "dev", "--write", "--reason", "fix data"], { env: open.env, stdin: WRITE, now: later });
  assert.equal(stale.exit, 0);
  assert.deepEqual(stale.json.analysis.knowledge, { build: open.build, stale: true });
  assert.equal(kbFinding(stale.json).action, "info");
  assert.ok(stale.json.analysis.findings.some((f) => f.rule === "KB-STALE" && f.action === "info"));

  const prot = setup({ protected: true, stale: true });
  const refused = await runCli(["check", "-", "-i", "dev", "--write", "--reason", "fix data", "--allow-protected"], {
    env: prot.env,
    stdin: WRITE,
    now: later,
  });
  assert.equal(refused.exit, 3);
  assert.equal(kbFinding(refused.json).action, "block");
});

// B-613 (SAN-20), B-253: whenever the knowledge does not know a name, stale or current, the
// wrapper checks it on the instance before the script's first line.
const fakeInstance = async () => {
  const { createRuntime, scriptsPageAnswer } = await import("../../eval/fake-glide/index.mjs");
  const runtime = createRuntime();
  return { runtime, fetchImpl: fakeFetch(scriptsBackground(scriptsPageAnswer(runtime))).fetchImpl };
};

test("the run asserts the names the knowledge does not know before the script's first line, stale or current", async () => {
  // Current: old, but not contradicted (OD-16). Stale: a later run reported another build tag.
  for (const stale of [true, false]) {
    const { env } = setup({ stale, extracted: FAKE_KB });
    const later = () => TAKEN + 400 * DAY;
    const dry = await runCli(["run", "-", "-i", "dev", "--dry-run", "--show-wrapped", "--max-stdout", "1048576"], { env, stdin: READ, now: later });
    assert.deepEqual(dry.json.analysis.asserted, ["incident.u_missing"], `stale: ${stale}`);
    assert.match(dry.json.wrapped, /"schema":\{"incident":\["u_missing"\]\}/);
    const { runtime, fetchImpl } = await fakeInstance();
    const { exit, json } = await runCli(["run", "-", "-i", "dev", "--no-history"], { env, stdin: READ, fetchImpl, now: later });
    assert.equal(exit, 1);
    assert.deepEqual([json.failure, json.returned, json.ran, json.error], ["precondition", false, "no", undefined]);
    assert.equal(json.writesMayHaveCommitted, undefined);
    assert.deepEqual(json.precondition, {
      kind: "schema",
      message:
        "A4S_SCHEMA: incident.u_missing does not exist on this instance (checked before the first line of the script, so none of it ran). " +
        "Did you mean incident.u_missing_ci?",
      missing: [{ table: "incident", field: "u_missing", suggestions: ["incident.u_missing_ci"] }],
    });
    assert.equal(runtime.runs.length, 1);
  }
  // --raw posts no wrapper: nothing can assert, and the finding says no more than that the name may be new.
  const rawRead = "var gr = new GlideRecord('incident');\ngr.addQuery('u_missing', 'x');\ngr.setLimit(5);\ngr.query();\ngs.print(gr.getRowCount());\n";
  const raw = await runCli(["run", "-", "-i", "dev", "--dry-run", "--raw", "--show-wrapped"], { env: setup().env, stdin: rawRead });
  assert.doesNotMatch(raw.json.wrapped, /"schema":/);
  assert.match(kbFinding(raw.json).message, /It may be newer than knowledge build \S+; --raw cannot check it on the instance\.$/);
});

test("current knowledge: a typo in a read query stops the run before its first line instead of returning a wrong count", async () => {
  const { build, env } = setup({ extracted: FAKE_KB });
  const { runtime, fetchImpl } = await fakeInstance();
  const count = (query) =>
    `gs.print('started');\nvar ga = new GlideAggregate('incident');\nga.addEncodedQuery('${query}');\nga.addAggregate('COUNT');\nga.query();\nreturn ga.next() ? Number(ga.getAggregate('COUNT')) : 0;\n`;
  const run = (text) => {
    const { file, cwd } = scratch(text);
    return runCli(["run", file, "-i", "dev", "--no-history"], { env, cwd, fetchImpl, now: () => TAKEN + DAY });
  };
  // The platform drops a condition on an unknown field: unchecked, this returns every P1 (4), not the active ones (3).
  const typo = await run(count("activ=true^priority=1"));
  assert.equal(typo.exit, 1);
  assert.deepEqual([typo.json.ok, typo.json.failure, typo.json.returned, typo.json.logs], [false, "precondition", false, []]);
  assert.deepEqual([typo.json.ran, typo.json.precondition.kind], ["no", "schema"]);
  assert.match(
    typo.json.precondition.message,
    /^A4S_SCHEMA: incident\.activ does not exist on this instance \(.*so none of it ran\)\. Did you mean incident\.active\?$/,
  );
  const finding = kbFinding(typo.json);
  assert.deepEqual([finding.rule, finding.action, finding.suggestions], ["KB-UNKNOWN-FIELD", "warn", ["active"]]);
  assert.match(finding.message, new RegExp(`It may be newer than knowledge build ${build}: the run checks it on the instance before the script's first line`));
  assert.deepEqual(runtime.writes, []);
  assert.equal(typo.json.kb.stale, false);
  const fixed = await run(count("active=true^priority=1"));
  assert.deepEqual([fixed.exit, fixed.json.result, fixed.json.logs, fixed.json.kb.stale], [0, 3, ["started"], false]);
  assert.equal(fixed.json.analysis?.asserted, undefined, "every name is in the knowledge: nothing to assert");
  assert.doesNotMatch(runtime.runs.at(-1).script, /"schema":/);
});

test("a write forced past the unknown-field block is still checked on the instance first; with --raw neither --force nor a comment sends it", async () => {
  // A write keeps its journal: --no-history and --raw are refused with --write (B-024).
  const { env } = setup({ extracted: FAKE_KB });
  const { runtime, fetchImpl } = await fakeInstance();
  const before = runtime.rows("incident").length;
  const script = "var gr = new GlideRecord('incident');\ngr.addQuery('actve', false);\ngr.deleteMultiple();\n";
  const write = ["run", "-", "-i", "dev", "--write", "--reason", "clean up inactive incidents"];
  const run = (extra, stdin = script) => runCli([...write, ...extra], { env, stdin, fetchImpl, now: () => TAKEN + DAY, approve: true });
  const blocked = await run([]);
  assert.equal(blocked.exit, 3, "the --write refusal is unchanged");
  assert.equal(kbFinding(blocked.json).action, "block");
  const forced = await run(["--force", "--allow", "WRITE-UNVERIFIED-FILTER:incident"]);
  assert.equal(forced.exit, 1);
  assert.deepEqual(forced.json.analysis.forced, ["KB-UNKNOWN-FIELD"]);
  assert.deepEqual(forced.json.analysis.asserted, ["incident.actve"]);
  assert.deepEqual(forced.json.precondition.missing, [{ table: "incident", field: "actve", suggestions: ["incident.active"] }]);
  // The check ended before the script's first line, with the run's nonce: nothing was written, so no do-not-re-run (B-279).
  assert.deepEqual([forced.json.ran, forced.json.writesMayHaveCommitted], ["no", undefined]);
  assert.match(forced.json.next, /^Fix the names in precondition\.missing/);
  // --raw posts no wrapper, so nothing could check the name: a write with --raw is refused before its script is read
  // (B-024), so neither --force nor a suppression comment gets it sent.
  const raw = await run(["--force", "--allow", "WRITE-UNVERIFIED-FILTER:incident", "--raw"]);
  assert.deepEqual([raw.exit, raw.json.failure], [64, "usage"]);
  assert.match(raw.json.message, /^--raw is refused with --write/);
  const comment = "// ai4snow-disable-next-line KB-UNKNOWN-FIELD -- user says it was added today\ngr.addQuery";
  const commented = await run(["--allow", "WRITE-UNVERIFIED-FILTER:incident", "--raw"], script.replace("gr.addQuery", comment));
  assert.deepEqual([commented.exit, commented.json.failure], [64, "usage"]);
  assert.equal(runtime.runs.length, 1, "only the wrapped run was sent");
  assert.deepEqual(runtime.writes, []);
  assert.equal(runtime.rows("incident").length, before);
});

// FIX-010 (RETRO-718692b, finding 1): a table-existence check proves only that the table exists.
test("a table-existence check no longer turns off the field checks: a guarded delete over a misspelt filter is refused and sends nothing", async () => {
  const { createRuntime, loadSeed, scriptsPageAnswer } = await import("../../eval/fake-glide/index.mjs");
  const seed = loadSeed();
  seed.tables.x_acme_wo_order = {
    label: "Work order",
    fields: { active: { type: "boolean", default: true }, u_priority: {} },
    rows: [
      { active: false, u_priority: "1" },
      { active: true, u_priority: "2" },
    ],
  };
  const runtime = createRuntime({ seed });
  const fetchImpl = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime))).fetchImpl;
  const { env } = setup({ extracted: FAKE_KB });
  // Unchecked, the platform drops the condition on `actve` and deletes every work order.
  const body = "var gr = new GlideRecord('x_acme_wo_order');\ngr.addQuery('actve', false);\ngr.deleteMultiple();\n";
  const variants = [
    `if (!gs.tableExists('x_acme_wo_order')) return;\n${body}`,
    body.replace("\n", "\nif (!gr.isValid()) return;\n"),
    `${body}var other = new GlideRecord('x_acme_wo_order');\nreturn other.isValid();\n`,
    `var user = new GlideRecord('sys_user');\nif (!user.isValidField('actve')) return;\n${body}`,
  ];
  const write = ["--write", "--reason", "remove the inactive work orders"];
  for (const stdin of variants) {
    const { exit, json } = await runCli(["run", "-", "-i", "dev", ...write], { env, stdin, fetchImpl, now: () => TAKEN + DAY });
    assert.deepEqual([exit, json.failure], [3, "blocked"], stdin);
    assert.deepEqual(
      json.analysis.findings.filter((f) => f.rule === "KB-UNKNOWN-FIELD" || f.rule === "WRITE-UNVERIFIED-FILTER").map((f) => `${f.rule}:${f.action}`),
      ["KB-UNKNOWN-FIELD:block", "WRITE-UNVERIFIED-FILTER:block"],
      stdin,
    );
  }
  assert.deepEqual(runtime.runs, [], "nothing was sent");
  assert.equal(runtime.rows("x_acme_wo_order").length, 2);
  // A guard on the field, on the record's own table, is still accepted.
  const guarded = body.replace("\n", "\nif (!gr.isValidField('actve')) return;\n");
  const accepted = await runCli(["check", "-", "-i", "dev", ...write], { env, stdin: guarded, now: () => TAKEN + DAY });
  assert.deepEqual([accepted.exit, kbFinding(accepted.json)], [0, undefined]);
});

// FIX-123: with --write a check that a table exists exempts no table the knowledge lacks.
test("a guarded --write delete on a table the knowledge lacks is refused and deletes nothing, wherever the guard sits", async () => {
  const { createRuntime, loadSeed, scriptsPageAnswer } = await import("../../eval/fake-glide/index.mjs");
  const seed = loadSeed();
  // Newer than the knowledge: the instance has the table, kb-mini does not.
  seed.tables.x_acme_new = {
    label: "New",
    fields: { active: { type: "boolean", default: true } },
    rows: [{ active: false }, { active: true }, { active: true }],
  };
  const body = "var gr = new GlideRecord('x_acme_new');\ngr.addQuery('actve', false);\ngr.deleteMultiple();\n";
  const variants = [
    `if (!gs.tableExists('x_acme_new')) return;\n${body}`,
    body.replace("\n", "\nif (!gr.isValid()) return;\n"),
    `${body}return gr.isValid();\n`,
  ];
  // The control: like the platform, the fake instance drops the condition on `actve` and deletes
  // every row (the wrapper runs a script as a function's body, so it may return).
  const control = createRuntime({ seed });
  control.run(`(function () {\n${variants[0]}})();`);
  assert.deepEqual(control.rows("x_acme_new"), []);

  const runtime = createRuntime({ seed });
  const fetchImpl = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime))).fetchImpl;
  const { env } = setup({ extracted: FAKE_KB });
  for (const stdin of variants) {
    const { exit, json } = await runCli(["run", "-", "-i", "dev", "--write", "--reason", "remove the inactive rows"], {
      env,
      stdin,
      fetchImpl,
      now: () => TAKEN + DAY,
    });
    assert.deepEqual([exit, json.failure], [3, "blocked"], stdin);
    assert.deepEqual(
      json.analysis.findings.filter((f) => f.rule.startsWith("KB-")).map((f) => `${f.rule}:${f.action}`),
      ["KB-UNKNOWN-TABLE:block"],
      stdin,
    );
  }
  assert.deepEqual(runtime.runs, [], "nothing was sent");
  assert.equal(runtime.rows("x_acme_new").length, 3);
});

// FIX-123: --allow runs a tier-X write without --write (B-255's write mode), and there too a check
// that a table exists exempts no table the knowledge lacks. FIX-155: there its KB-UNKNOWN-TABLE is
// refused as with --write, nothing is sent, and once --force lowers it the run checks the table
// before line 1.
test("a dynamic delete --allow runs without --write is refused for a checked table the knowledge lacks, and once forced stops before line 1 where it is missing", async () => {
  const { createRuntime, loadSeed, scriptsPageAnswer } = await import("../../eval/fake-glide/index.mjs");
  const seed = loadSeed();
  // Newer than the knowledge: the instance has the table, kb-mini does not.
  seed.tables.x_acme_new = {
    label: "New",
    fields: { active: { type: "boolean", default: true } },
    rows: [{ active: false }, { active: true }, { active: true }],
  };
  const stdin =
    "var gr = new GlideRecord('x_acme_new');\ngr.addQuery('actve', false);\nvar m = ['delete', 'Multiple'].join('');\ngr[m]();\nreturn gr.isValid();\n";
  // The control: like the platform, the fake instance drops the condition on `actve` and deletes every row.
  const control = createRuntime({ seed });
  control.run(`(function () {\n${stdin}})();`);
  assert.deepEqual(control.rows("x_acme_new"), []);

  const runtime = createRuntime({ seed });
  const fetchImpl = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime))).fetchImpl;
  const { env } = setup({ extracted: FAKE_KB });
  const argv = ["run", "-", "-i", "dev", "--allow", "EXEC-DYNAMIC-MEMBER", "--reason", "remove the inactive rows"];
  const dry = await runCli([...argv, "--dry-run"], { env, stdin, now: () => TAKEN + DAY });
  assert.deepEqual(
    [
      dry.exit,
      dry.json.mode,
      dry.json.analysis.findings.filter((f) => f.rule.startsWith("KB-")).map((f) => `${f.rule}:${f.action}`),
      dry.json.analysis.asserted,
    ],
    [3, "write", ["KB-UNKNOWN-TABLE:block"], ["x_acme_new"]],
  );
  const refused = await runCli(argv, { env, stdin, fetchImpl, now: () => TAKEN + DAY, approve: true });
  assert.deepEqual([refused.exit, refused.json.failure, refused.json.ran], [3, "blocked", "no"]);
  assert.deepEqual(runtime.runs, [], "nothing was sent");
  assert.equal(runtime.rows("x_acme_new").length, 3);
  // --force lowers it as with --write: the run is sent, and the check before line 1 stops it on an instance without the table.
  const bare = createRuntime();
  const forced = await runCli([...argv, "--force"], {
    env,
    stdin,
    fetchImpl: fakeFetch(scriptsBackground(scriptsPageAnswer(bare))).fetchImpl,
    now: () => TAKEN + DAY,
    approve: true,
  });
  assert.deepEqual([forced.exit, forced.json.failure, forced.json.ran, forced.json.writesMayHaveCommitted], [1, "precondition", "no", undefined]);
  assert.match(
    forced.json.precondition.message,
    /^A4S_SCHEMA: x_acme_new does not exist on this instance \(checked before the first line of the script, so none of it ran\)/,
  );
  assert.equal(bare.runs.length, 1, "the forced run was sent and stopped by the check");
  assert.deepEqual(bare.writes, []);
});

// FIX-008 (RETRO-939dc41): a field written as its label, with capitals or spaces, is no field name.
test("a --write loop over a field written as its label is refused and sends nothing, with or without knowledge", async () => {
  const { createRuntime, loadSeed, scriptsPageAnswer } = await import("../../eval/fake-glide/index.mjs");
  const seed = loadSeed();
  seed.tables.task.fields.assignment_group = { label: "Assignment group" };
  seed.tables.incident.rows.forEach((row, i) => (row.assignment_group = i < 3 ? "network" : "service_desk"));
  const loop = (name) =>
    `var gr = new GlideRecord('incident');\ngr.addQuery('${name}', 'network');\ngr.query();\nwhile (gr.next()) {\n  gr.setValue('short_description', 'Escalated');\n  gr.update();\n}\n`;
  // The control: like the platform, the fake instance drops the condition on the label and updates every row.
  const control = createRuntime({ seed });
  control.run(loop("Assignment group"));
  assert.equal(control.writes.filter((w) => w.op === "update").length, 12);

  const runtime = createRuntime({ seed });
  const fetchImpl = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime))).fetchImpl;
  const known = setup({ extracted: FAKE_KB }).env;
  const unknown = testEnv();
  writeInstance(unknown, "dev");
  const write = ["--write", "--reason", "escalate the network incidents"];
  for (const [env, kb] of [
    [known, "with knowledge"],
    [unknown, "without knowledge"],
  ]) {
    for (const extra of [[], ["--force"]]) {
      const { exit, json } = await runCli(["run", "-", "-i", "dev", ...write, ...extra], {
        env,
        stdin: loop("Assignment group"),
        fetchImpl,
        now: () => TAKEN + DAY,
      });
      assert.deepEqual([exit, json.failure, kbFinding(json).action, json.analysis.forced], [3, "blocked", "block", undefined], `${kb} ${extra}`);
    }
    // A read with the label is a warning, which names the field when the knowledge has the label.
    const { file, cwd } = scratch(
      "var gr = new GlideRecord('incident');\ngr.addQuery('Priority', 1);\ngr.setLimit(5);\ngr.query();\nreturn gr.getRowCount();\n",
    );
    const read = await runCli(["check", file, "-i", "dev"], { env, cwd, now: () => TAKEN + DAY });
    const f = kbFinding(read.json);
    assert.deepEqual([read.exit, read.json.decision, f.action, f.suggestions], [0, "warn", "warn", kb === "with knowledge" ? ["priority"] : undefined], kb);
  }
  assert.deepEqual(runtime.runs, [], "nothing was sent");
  // The field's name passes, and the loop updates only the rows it selects.
  const { exit, json } = await runCli(["run", "-", "-i", "dev", ...write], {
    env: known,
    stdin: loop("assignment_group"),
    fetchImpl,
    now: () => TAKEN + DAY,
    approve: true,
  });
  assert.equal(exit, 0, JSON.stringify(json.error ?? json.analysis));
  assert.equal(runtime.writes.filter((w) => w.op === "update").length, 3);
});

// B-029 (I3-SCR-02): a choice label or a person's name written with setValue is stored as it is
// given, so the record gets no choice and no reference. With current knowledge --write refuses it
// on every path; on stale knowledge it warns.
test("a --write of a choice label or a display value as the stored value exits 3 and sends nothing, --force and a comment too; the stored value and the sys_id run", async () => {
  const { createRuntime, scriptsPageAnswer } = await import("../../eval/fake-glide/index.mjs");
  const target = (line) =>
    `var gr = new GlideRecord('incident');\nif (!gr.get('number', 'INC0010001')) return null;\n${line}\ngr.update();\nreturn gr.getValue('state');\n`;
  const label = target("gr.setValue('state', 'Closed');");
  const name = target("gr.setValue('assigned_to', 'Beth Anglin');");
  // The control: like the platform, GlideRecord stores the label as given, so the record gets no choice.
  const control = createRuntime({ glideQuery: true });
  control.run("var gr = new GlideRecord('incident');\nif (gr.get('number', 'INC0010001')) {\n  gr.setValue('state', 'Closed');\n  gr.update();\n}");
  assert.equal(control.rows("incident").find((row) => row.number === "INC0010001").state, "Closed");
  // GlideQuery refuses a value that is no choice and writes nothing (provisional in the fake runtime).
  const refused = control.run("new GlideQuery('incident').where('number', 'INC0010001').update({ state: 'Resolved' });");
  assert.match(refused.error.message, /Invalid choice 'Resolved' for field 'state'/);
  assert.deepEqual(refused.writes, []);

  const runtime = createRuntime();
  const fetchImpl = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime))).fetchImpl;
  const { env } = setup({ extracted: FAKE_KB });
  const write = ["--write", "--reason", "close the incident"];
  const cli = (argv, stdin) => runCli(argv, { env, stdin, fetchImpl, now: () => TAKEN + DAY, approve: true });
  for (const [script, rule, fix] of [
    [label, "KB-CHOICE-VALUE", /^Write the stored value '7'\.$/],
    [name, "KB-REFERENCE-LITERAL", /setDisplayValue\('assigned_to', …\)/],
  ]) {
    const commented = script.replace("gr.setValue", `// ai4snow-disable-next-line ${rule} -- the user says it is right\ngr.setValue`);
    for (const [argv, stdin] of [
      [["run", "-", "-i", "dev", ...write], script],
      [["run", "-", "-i", "dev", ...write, "--force"], script],
      [["run", "-", "-i", "dev", ...write], commented],
      [["run", "-", "-i", "dev", ...write, "--dry-run"], script],
      [["check", "-", "-i", "dev", ...write], script],
      [["check", "-", "-i", "dev", ...write, "--force"], commented],
    ]) {
      const { exit, json } = await cli(argv, stdin);
      const f = json.analysis.findings.find((x) => x.rule === rule);
      assert.deepEqual([exit, json.ran ?? "no", f.action, f.resolve, json.analysis.forced], [3, "no", "block", "fix", undefined], `${rule} ${argv.join(" ")}`);
      assert.match(f.fix, fix);
    }
  }
  // A protected profile refuses the write itself, with the finding.
  const prot = setup({ protected: true, extracted: FAKE_KB });
  const onProtected = await runCli(["check", "-", "-i", "dev", ...write], {
    env: prot.env,
    stdin: label,
    fetchImpl,
    now: () => TAKEN + DAY,
    approve: true,
  });
  assert.deepEqual(
    [onProtected.exit, onProtected.json.ran ?? "no", onProtected.json.analysis.findings.find((f) => f.rule === "KB-CHOICE-VALUE").action],
    [3, "no", "block"],
  );
  const protectedRun = await runCli(["run", "-", "-i", "dev", ...write], {
    env: prot.env,
    stdin: label,
    fetchImpl,
    now: () => TAKEN + DAY,
    approve: true,
  });
  assert.deepEqual([protectedRun.exit, protectedRun.json.ran ?? "no"], [3, "no"]);
  assert.deepEqual(runtime.runs, [], "nothing was sent");
  // On stale knowledge both warn: check exits 0 with the warnings.
  const stale = setup({ stale: true, extracted: FAKE_KB });
  const both = target("gr.setValue('state', 'Closed');\ngr.setValue('assigned_to', 'Beth Anglin');");
  const warned = await runCli(["check", "-", "-i", "dev", ...write], { env: stale.env, stdin: both, now: () => TAKEN + 2 * DAY });
  assert.deepEqual(
    [warned.exit, warned.json.analysis.findings.filter((f) => f.rule !== "KB-STALE" && f.rule.startsWith("KB-")).map((f) => `${f.rule}:${f.action}`)],
    [0, ["KB-CHOICE-VALUE:warn", "KB-REFERENCE-LITERAL:warn"]],
  );
  // The stored value and the sys_id run, and the record gets them.
  const beth = runtime.rows("sys_user").find((u) => u.user_name === "beth.anglin").sys_id;
  const { exit, json } = await cli(["run", "-", "-i", "dev", ...write], target(`gr.setValue('state', '7');\ngr.setValue('assigned_to', '${beth}');`));
  assert.equal(exit, 0, JSON.stringify(json.error ?? json.analysis));
  const row = runtime.rows("incident").find((r) => r.number === "INC0010001");
  assert.deepEqual([row.state, row.assigned_to], ["7", beth]);
});

// FIX-034: a field label is a certain miss everywhere: in an encoded query --write refuses it, with or
// without knowledge; in a read it warns; and no label is checked before the script's first line.
test("a --write updateMultiple over an encoded query with a label exits 3 and sends nothing, with or without knowledge, --force too", async () => {
  const { createRuntime, loadSeed, scriptsPageAnswer } = await import("../../eval/fake-glide/index.mjs");
  const seed = loadSeed();
  seed.tables.task.fields.assignment_group = { label: "Assignment group" };
  seed.tables.incident.rows.forEach((row, i) => (row.assignment_group = i < 3 ? "network" : "service_desk"));
  const update = (field) =>
    `var gr = new GlideRecord('incident');\ngr.addEncodedQuery('active=true^${field}=network');\ngr.setValue('short_description', 'Escalated');\ngr.updateMultiple();\n`;
  // The control: like the platform, the fake instance drops the term with the label and updates every active row.
  const control = createRuntime({ seed });
  control.run(update("Assignment group"));
  assert.equal(control.writes.filter((w) => w.op === "update").length, 7);

  const runtime = createRuntime({ seed });
  const fetchImpl = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime))).fetchImpl;
  const known = setup({ extracted: FAKE_KB }).env;
  const unknown = testEnv();
  writeInstance(unknown, "dev");
  const write = ["--write", "--reason", "escalate the network incidents"];
  for (const [env, kb] of [
    [known, "with knowledge"],
    [unknown, "without knowledge"],
  ]) {
    for (const extra of [[], ["--force"]]) {
      const { exit, json } = await runCli(["run", "-", "-i", "dev", ...write, ...extra], {
        env,
        stdin: update("Assignment group"),
        fetchImpl,
        now: () => TAKEN + DAY,
      });
      const f = json.analysis.findings.find((x) => x.rule === "KB-ENCODED-QUERY");
      assert.deepEqual([exit, json.failure, f.action, json.analysis.forced], [3, "blocked", "block", undefined], `${kb} ${extra}`);
    }
  }
  assert.deepEqual(runtime.runs, [], "nothing was sent");
  // The field's name passes, and the write updates only the rows it selects.
  const { exit, json } = await runCli(["run", "-", "-i", "dev", ...write], {
    env: known,
    stdin: update("assignment_group"),
    fetchImpl,
    now: () => TAKEN + DAY,
    approve: true,
  });
  assert.equal(exit, 0, JSON.stringify(json.error ?? json.analysis));
  assert.equal(runtime.writes.filter((w) => w.op === "update").length, 3);
});

test("with --write a label on a record whose table is a helper's parameter, A4S.params.table || 'incident' or a getRefRecord() record exits 3 and sends nothing, with or without knowledge", async () => {
  const { createRuntime, loadSeed, scriptsPageAnswer } = await import("../../eval/fake-glide/index.mjs");
  const seed = loadSeed();
  seed.tables.task.fields.assignment_group = { label: "Assignment group" };
  seed.tables.incident.rows.forEach((row, i) => (row.assignment_group = i < 3 ? "network" : "service_desk"));
  const loop =
    "gr.addQuery('Assignment group', 'network');\ngr.query();\nwhile (gr.next()) {\n  gr.setValue('short_description', 'Escalated');\n  gr.update();\n}";
  const indent = (text) => text.replace(/\n/g, "\n  ");
  const forms = {
    "a helper's parameter": `function esc(t) {\n  var gr = new GlideRecord(t);\n  ${indent(loop)}\n}\nesc('incident');\n`,
    "A4S.params.table || 'incident'": `var gr = new GlideRecord(A4S.params.table || 'incident');\n${loop}\n`,
    "a getRefRecord() record": `var task = new GlideRecord('task');\ntask.setLimit(1);\ntask.query();\nif (task.next()) {\n  var gr = task.parent.getRefRecord();\n  ${indent(loop)}\n}\n`,
  };
  // The control: like the platform, the fake instance drops the condition on the label and updates every row.
  const control = createRuntime({ seed });
  control.run(forms["a helper's parameter"]);
  assert.equal(control.writes.filter((w) => w.op === "update").length, 12);

  const runtime = createRuntime({ seed });
  const fetchImpl = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime))).fetchImpl;
  const known = setup({ extracted: FAKE_KB }).env;
  const unknown = testEnv();
  writeInstance(unknown, "dev");
  const write = ["--write", "--reason", "escalate the network incidents"];
  for (const [env, kb] of [
    [known, "with knowledge"],
    [unknown, "without knowledge"],
  ]) {
    for (const [name, stdin] of Object.entries(forms)) {
      const { exit, json } = await runCli(["run", "-", "-i", "dev", ...write], { env, stdin, fetchImpl, now: () => TAKEN + DAY });
      const f = json.analysis.findings.find((x) => x.rule === "KB-UNKNOWN-FIELD");
      assert.deepEqual([exit, json.failure, f?.action], [3, "blocked", "block"], `${kb}, ${name}`);
    }
  }
  assert.deepEqual(runtime.runs, [], "nothing was sent");
});

test("a read-only run with a label in a filter and in a read warns and runs: no label is checked before the script's first line", async () => {
  const { createRuntime, scriptsPageAnswer } = await import("../../eval/fake-glide/index.mjs");
  const runtime = createRuntime();
  const fetchImpl = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime))).fetchImpl;
  const { env } = setup({ extracted: FAKE_KB });
  const { file, cwd } = scratch(
    "var gr = new GlideRecord('incident');\ngr.addQuery('Priority', 1);\ngr.setLimit(5);\ngr.query();\nvar out = [];\nwhile (gr.next()) out.push(gr.getValue('Assignment group'));\nreturn out.length;\n",
  );
  const { exit, json } = await runCli(["run", file, "-i", "dev", "--no-history"], { env, cwd, fetchImpl, now: () => TAKEN + DAY });
  assert.equal(exit, 0, JSON.stringify(json.error ?? json.analysis));
  assert.deepEqual(
    json.analysis.findings.filter((f) => f.rule === "KB-UNKNOWN-FIELD").map((f) => [f.action, f.line, f.suggestions]),
    [
      ["warn", 2, ["priority"]],
      ["warn", 6, ["assignment_group"]],
    ],
  );
  assert.equal(json.analysis.asserted, undefined);
  assert.equal(runtime.runs.length, 1, "the run was sent");
  assert.doesNotMatch(runtime.runs[0].script, /"schema":/);
});

// FIX-095 (FIX-012's negated-literal-bulk-write draft): a reference compares sys_ids, so a filter
// that negates a name or display value excludes nothing, and its bulk write reaches every row the
// other conditions select.
test("a --write bulk delete or update whose filter negates a name on a reference exits 3 and sends nothing, --force too; with the sys_id it runs", async () => {
  const { createRuntime, scriptsPageAnswer } = await import("../../eval/fake-glide/index.mjs");
  const notAssignedTo = (value, bulk) => `var gr = new GlideRecord('incident');\ngr.addQuery('assigned_to', '!=', '${value}');\n${bulk}\n`;
  const DELETE = "gr.deleteMultiple();";
  const UPDATE = "gr.setValue('priority', 1);\ngr.updateMultiple();";
  // The control: like the platform, the fake instance compares the sys_id, so the delete spares no incident.
  const control = createRuntime();
  control.run(notAssignedTo("admin", DELETE));
  assert.deepEqual(control.rows("incident"), []);

  const runtime = createRuntime();
  const rows = runtime.rows("incident").length;
  const fetchImpl = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime))).fetchImpl;
  const { env } = setup({ extracted: FAKE_KB });
  const write = ["run", "-", "-i", "dev", "--write", "--reason", "clean up the incidents of other assignees"];
  for (const bulk of [DELETE, UPDATE]) {
    for (const extra of [[], ["--force"]]) {
      const { exit, json } = await runCli([...write, ...extra], { env, stdin: notAssignedTo("admin", bulk), fetchImpl, now: () => TAKEN + DAY, approve: true });
      const f = kbFinding(json);
      assert.deepEqual(
        [exit, json.failure, json.ran, f.rule, f.action, json.analysis.forced],
        [3, "blocked", "no", "KB-REFERENCE-LITERAL", "block", undefined],
        `${bulk} ${extra}`,
      );
      assert.match(f.message, /'admin' is not one, so the condition excludes nothing: .* reaches every row the other conditions select\.$/);
    }
  }
  const checked = await runCli(["check", "-", "-i", "dev", "--write", "--reason", "r"], { env, stdin: notAssignedTo("admin", DELETE), now: () => TAKEN + DAY });
  assert.deepEqual([checked.exit, checked.json.decision, kbFinding(checked.json).action], [3, "block", "block"]);
  assert.deepEqual(runtime.runs, [], "nothing was sent");
  assert.equal(runtime.rows("incident").length, rows);
  // The same filter with the sys_id runs, and spares that user's incidents.
  const beth = runtime.rows("sys_user").find((u) => u.user_name === "beth.anglin").sys_id;
  const hers = runtime.rows("incident").filter((row) => row.assigned_to === beth).length;
  assert.ok(hers > 0 && hers < rows);
  const { exit, json } = await runCli(write, { env, stdin: notAssignedTo(beth, DELETE), fetchImpl, now: () => TAKEN + DAY, approve: true });
  assert.equal(exit, 0, JSON.stringify(json.error ?? json.analysis));
  // Every row but hers is read to be deleted, which PERF-HOT-TABLE-SCAN warns of on a large table (B-272).
  assert.deepEqual(
    (json.analysis?.findings ?? []).map((f) => [f.rule, f.action]),
    [["PERF-HOT-TABLE-SCAN", "warn"]],
    "no other finding",
  );
  assert.deepEqual(
    runtime.rows("incident").map((row) => row.assigned_to),
    Array(hers).fill(beth),
  );
});

// FIX-120: a negated condition the analyzer cannot read, or whose write is tied to the query by its
// values only, is not known to spare a row.
test("a --write bulk delete whose negated filter is unread, or whose rows' sys_ids it deletes later, exits 3 and sends nothing, --force too", async () => {
  const { createRuntime, scriptsPageAnswer } = await import("../../eval/fake-glide/index.mjs");
  const query = "var gr = new GlideRecord('incident');\n";
  const runtime = createRuntime();
  const fetchImpl = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime))).fetchImpl;
  const { env } = setup({ extracted: FAKE_KB });
  const write = ["run", "-", "-i", "dev", "--write", "--reason", "clean up the incidents of other assignees"];
  for (const [script, rule] of [
    [`${query}gr.addQuery('assigned_to', '!=', A4S.params.user);\ngr.deleteMultiple();\n`, "KB-UNREAD-CONDITION"],
    [`${query}gr.addQuery('active', true).addOrCondition('assigned_to', '!=', 'admin');\ngr.deleteMultiple();\n`, "KB-REFERENCE-LITERAL"],
    [
      `${query}gr.addQuery('assigned_to', '!=', 'admin');\ngr.query();\nvar ids = [];\nwhile (gr.next()) ids.push(gr.getUniqueValue());\nvar d = new GlideRecord('incident');\nd.addQuery('sys_id', 'IN', ids.join(','));\nd.deleteMultiple();\n`,
      "KB-REFERENCE-LITERAL",
    ],
    // FIX-253: an operand joined to an encoded query may hold a whole condition, and a test on the query's rows may choose what is deleted.
    [`${query}gr.addEncodedQuery('active=true^assigned_to=' + A4S.params.user);\ngr.deleteMultiple();\n`, "KB-UNREAD-CONDITION"],
    [
      `${query}gr.addQuery('assigned_to', '!=', 'admin');\ngr.query();\nvar state = '7';\nif (gr.next()) state = '1';\nvar d = new GlideRecord('incident');\nd.addQuery('state', state);\nd.deleteMultiple();\n`,
      "KB-REFERENCE-LITERAL",
    ],
  ]) {
    for (const extra of [[], ["--force"]]) {
      const { exit, json } = await runCli([...write, ...extra], { env, stdin: script, fetchImpl, now: () => TAKEN + DAY, approve: true });
      const f = kbFinding(json);
      assert.deepEqual([exit, json.failure, json.ran, f.rule, f.action], [3, "blocked", "no", rule, "block"], `${script} ${extra}`);
    }
  }
  assert.deepEqual(runtime.runs, [], "nothing was sent");
});

// FIX-155: the tables of GlideMultipleUpdate, GlideMultipleDelete and GlideQuery.parse are table
// uses, a label in a form the KB rules did not read is refused, and with knowledge a condition of a
// written record whose field the KB rules cannot read is refused on the write.
test("a --write bulk write through GlideMultipleDelete, GlideMultipleUpdate or GlideQuery.parse on a table the knowledge lacks exits 3 and sends nothing", async () => {
  const { runtime, fetchImpl } = await fakeInstance();
  const { env } = setup({ extracted: FAKE_KB });
  for (const [stdin, allow] of [
    ["if (!gs.tableExists('x_acme_new')) return;\nvar m = new GlideMultipleDelete('x_acme_new');\nm.addQuery('actve', false);\nm.execute();\n", []],
    ["var m = new GlideMultipleUpdate('x_acme_new');\nm.addQuery('actve', false);\nm.setValue('active', true);\nm.execute();\n", []],
    ["GlideQuery.parse('x_acme_new', 'actve=false').deleteMultiple();\n", ["--allow", "WRITE-UNFILTERED-BULK"]],
  ]) {
    const { exit, json } = await runCli(["run", "-", "-i", "dev", "--write", "--reason", "remove the inactive rows", ...allow], {
      env,
      stdin,
      fetchImpl,
      now: () => TAKEN + DAY,
      approve: true,
    });
    assert.deepEqual(
      [exit, json.failure, json.ran, json.analysis.findings.filter((f) => f.rule.startsWith("KB-")).map((f) => `${f.rule}:${f.action}`)],
      [3, "blocked", "no", ["KB-UNKNOWN-TABLE:block"]],
      stdin,
    );
  }
  assert.deepEqual(runtime.runs, [], "nothing was sent");
});

test("a --write bulk write over a label in an alternative, a GlideQuery's update object or applyEncodedQuery exits 3 and sends nothing, --force too", async () => {
  const { runtime, fetchImpl } = await fakeInstance();
  const { env } = setup({ extracted: FAKE_KB });
  const rows = runtime.rows("incident").length;
  for (const [stdin, rule] of [
    [
      "var gr = new GlideRecord('incident');\ngr.addQuery('active', true).addOrCondition('Assigned to', A4S.params.user);\ngr.deleteMultiple();\n",
      "KB-UNKNOWN-FIELD",
    ],
    ["new GlideQuery('incident').where('active', true).updateMultiple({ 'Short description': 'Escalated' });\n", "KB-UNKNOWN-FIELD"],
    ["var gr = new GlideRecord('incident');\ngr.initialize();\ngr.applyEncodedQuery('Short description=Escalated');\ngr.insert();\n", "KB-ENCODED-QUERY"],
  ]) {
    for (const extra of [[], ["--force"]]) {
      const { exit, json } = await runCli(["run", "-", "-i", "dev", "--write", "--reason", "escalate the active incidents", ...extra], {
        env,
        stdin,
        fetchImpl,
        now: () => TAKEN + DAY,
        approve: true,
      });
      const f = json.analysis.findings.find((x) => x.rule === rule);
      assert.deepEqual([exit, json.failure, json.ran, f?.action, json.analysis.forced], [3, "blocked", "no", "block", undefined], `${stdin} ${extra}`);
    }
  }
  assert.deepEqual(runtime.runs, [], "nothing was sent");
  assert.equal(runtime.rows("incident").length, rows);
});

test("a --write bulk delete over a condition whose field the analyzer cannot read, or on a record whose table it cannot tell, exits 3 and sends nothing, --force too", async () => {
  const { createRuntime, loadSeed, scriptsPageAnswer } = await import("../../eval/fake-glide/index.mjs");
  const seed = loadSeed();
  seed.tables.x_acme_wo_order = {
    label: "Work order",
    fields: { active: { type: "boolean", default: true }, u_priority: {} },
    rows: [
      { active: false, u_priority: "1" },
      { active: true, u_priority: "2" },
    ],
  };
  const helper =
    "var gr = new GlideRecord('x_acme_wo_order');\nfunction where(field, value) {\n  gr.addQuery(field, value);\n}\nwhere('actve', false);\ngr.deleteMultiple();\n";
  // The control: like the platform, the fake instance drops the condition on `actve` and deletes every work order.
  const control = createRuntime({ seed });
  control.run(helper);
  assert.deepEqual(control.rows("x_acme_wo_order"), []);

  const runtime = createRuntime({ seed });
  const fetchImpl = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime))).fetchImpl;
  const { env } = setup({ extracted: FAKE_KB });
  const write = ["run", "-", "-i", "dev", "--write", "--reason", "remove the inactive work orders"];
  for (const [stdin, allow] of [
    [helper, "WRITE-UNFILTERED-BULK"],
    ["var gr = new GlideRecord(A4S.params.table);\ngr.addQuery('actve', false);\ngr.deleteMultiple();\n", "WRITE-UNRESOLVED-TABLE"],
    ["var m = new GlideMultipleDelete('x_acme_wo_order');\nm.addQuery(A4S.params.field, false);\nm.execute();\n", "WRITE-UNFILTERED-BULK"],
  ]) {
    for (const extra of [[], ["--force"]]) {
      const { exit, json } = await runCli([...write, "--allow", allow, ...extra], { env, stdin, fetchImpl, now: () => TAKEN + DAY, approve: true });
      const f = kbFinding(json);
      assert.deepEqual([exit, json.failure, json.ran, f.rule, f.action], [3, "blocked", "no", "KB-UNREAD-CONDITION", "block"], `${stdin} ${extra}`);
    }
  }
  assert.deepEqual(runtime.runs, [], "nothing was sent");
  assert.equal(runtime.rows("x_acme_wo_order").length, 2);
});

test("a name no table the record may be on has is checked on every one; a variable reused for another table is not flagged", async () => {
  const { createRuntime, loadSeed, scriptsPageAnswer } = await import("../../eval/fake-glide/index.mjs");
  // The instance has incident.u_xx (added after the build), sys_user has no such field, and the knowledge lists neither.
  const seed = loadSeed();
  seed.tables.incident.fields.u_xx = { label: "X" };
  const runtime = createRuntime({ seed });
  const { env } = setup({ extracted: FAKE_KB });
  const script =
    "var ga = new GlideAggregate(A4S.params.on === 'incident' ? 'incident' : 'sys_user');\nga.addQuery('u_xx', 'x');\nga.addAggregate('COUNT');\nga.query();\nreturn ga.next() ? Number(ga.getAggregate('COUNT')) : 0;\n";
  const { exit, json } = await runCli(["run", "-", "-i", "dev", "--no-history"], {
    env,
    stdin: script,
    fetchImpl: fakeFetch(scriptsBackground(scriptsPageAnswer(runtime))).fetchImpl,
    now: () => TAKEN + DAY,
  });
  assert.deepEqual(json.analysis.asserted, ["incident.u_xx", "sys_user.u_xx"]);
  assert.match(kbFinding(json).message, /The record may be on any of incident, sys_user\./);
  // Checking incident alone passed, and the count of every user (the condition dropped) came back with exit 0.
  assert.equal(exit, 1);
  assert.deepEqual(
    json.precondition.missing.map(({ table, field }) => `${table}.${field}`),
    ["sys_user.u_xx"],
  );
  assert.deepEqual(json.logs, []);
  // One variable for two tables, every name on the table it is used with: no finding, nothing checked, the run goes.
  const reused = [
    "var gr = new GlideRecord('incident');",
    "gr.addQuery('priority', 1);",
    "gr.setLimit(1);",
    "gr.query();",
    "var first = gr.next() ? gr.getValue('number') : null;",
    "var gr = new GlideRecord('sys_user');",
    "gr.addQuery('user_name', 'admin');",
    "gr.setLimit(1);",
    "gr.query();",
    "return { first: first, admin: gr.next() ? gr.getValue('name') : null };",
  ].join("\n");
  const checked = await runCli(["check", "-", "-i", "dev"], { env, stdin: reused });
  assert.deepEqual([checked.exit, checked.json.analysis.findings.filter((f) => f.rule.startsWith("KB-")), checked.json.analysis.asserted], [0, [], undefined]);
  const ran = await runCli(["run", "-", "-i", "dev", "--no-history"], {
    env,
    stdin: reused,
    fetchImpl: fakeFetch(scriptsBackground(scriptsPageAnswer(runtime))).fetchImpl,
    now: () => TAKEN + DAY,
  });
  assert.equal(ran.exit, 0, JSON.stringify(ran.json.error));
  assert.equal(typeof ran.json.result.first, "string");
});

test("A4S.count is checked as the GlideAggregate it runs: its table and the fields of its query", async () => {
  const { env } = setup({ extracted: FAKE_KB });
  const { file, cwd } = scratch("return [A4S.count('incidnet', 'active=true'), A4S.count('incident', 'activ=true^priority=1')];\n");
  const checked = await runCli(["check", file, "-i", "dev"], { env, cwd });
  assert.deepEqual(
    checked.json.analysis.findings.filter((f) => f.rule.startsWith("KB-")).map((f) => [f.rule, f.suggestions]),
    [
      ["KB-UNKNOWN-TABLE", ["incident"]],
      ["KB-UNKNOWN-FIELD", ["active"]],
    ],
  );
  assert.deepEqual(checked.json.analysis.asserted, ["incident.activ", "incidnet"]);
  const { runtime, fetchImpl } = await fakeInstance();
  const { exit, json } = await runCli(["run", file, "-i", "dev", "--no-history"], { env, cwd, fetchImpl, now: () => TAKEN + DAY });
  assert.equal(exit, 1);
  assert.equal(
    json.precondition.message,
    "A4S_SCHEMA: incident.activ, incidnet do not exist on this instance (checked before the first line of the script, so none of it ran). " +
      "Did you mean incident.active for incident.activ; incident for incidnet?",
  );
  assert.deepEqual(json.precondition.missing, [
    { table: "incident", field: "activ", suggestions: ["incident.active"] },
    { table: "incidnet", suggestions: ["incident"] },
  ]);
  assert.equal(runtime.runs.length, 1);
});
