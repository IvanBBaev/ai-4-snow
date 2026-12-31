// B-035 (OD-53 I4-U4; OD-42 D6) at the CLI: TableUtils's drops are WRITE-SCHEMA, tier X. Their
// never-list row has scope `frame` (applied in a story frame, B-947), so outside a frame a drop
// keeps its tier: blocked without its allow, refused on a protected profile under every flag, its
// dry run with --allow-protected included, and nothing is sent. Every form is judged under every
// flag by test/analyzer/bypass.test.js; here each form runs end to end, and p19 on every path.
// Apart from test/cli/never-list.test.js so that each file stays well under the per-file timeout.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { RULE_CATALOG } from "../../build/analyzer/verdict.js";
import { recordCapabilities } from "../../build/knowledge/capabilities.js";
import { knowledgeDir } from "../../build/knowledge/store.js";
import { dataDir, FIXED_NOW, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";
import { allowOf, approvalsFor, approvalsOf } from "../support/approve.mjs";

/** One `--allow` for each entry. */
const flagsOf = (entries) => entries.flatMap((entry) => ["--allow", entry]);

/** The profiles, by protection and class. */
const PROFILES = {
  unprotected: { protected: false, dataClass: "synthetic" },
  protected: { protected: true, dataClass: "internal" },
};

const TICKET = ["--allow-protected", "--reason", "the user confirmed", "--ticket", "CHG0000001"];

const TABLE = "x_acme_tmp";
const DROP_FORMS = {
  literal: (method) => `new TableUtils('${TABLE}').${method}();`,
  aliased: (method) => `var T = TableUtils;\nvar tu = new T();\ntu.${method}('${TABLE}');`,
  "global.TableUtils": (method) => `new global.TableUtils('${TABLE}').${method}('${TABLE}');`,
};
const P19 = `var t = '${TABLE}';\nnew TableUtils(t).dropTableAndExtensions(t);\nreturn 1;`;
/** [what, script, the WRITE-SCHEMA finding's table: a name, undefined when unresolved, null for none (the X rule is EXEC-DYNAMIC-MEMBER)]. */
const DROPS = [
  ["SCR's p19", P19, TABLE],
  ...[
    ...["drop", "dropAndClean", "dropTableAndExtensions"].flatMap((method) =>
      Object.entries(DROP_FORMS).map(([form, make]) => [`${method}(), ${form}`, make(method), TABLE]),
    ),
    ["a computed name", `var u = new TableUtils('${TABLE}');\nu['dro' + 'p']();`, TABLE],
    ["a computed name the analyzer cannot resolve", `var u = new TableUtils('${TABLE}');\nu[gs.getProperty('x_acme.method')]();`, null],
    ["a helper that returns the instance", `function mk(t) {\n  return new TableUtils(t);\n}\nmk('${TABLE}').dropTableAndExtensions('${TABLE}');`, TABLE],
    ["a drop the API page does not list", `new TableUtils('${TABLE}').dropTableAndSequence();`, undefined],
    // FIX-106 judges a drop run through .call or .apply as its call, with the table that run gives it.
    [".call", `var u = new TableUtils();\nu.drop.call(u, '${TABLE}');`, TABLE],
    [".apply", `var u = new TableUtils();\nu.dropAndClean.apply(u, ['${TABLE}']);`, TABLE],
  ].map(([what, body, table]) => [what, `${body}\nreturn 1;`, table]),
];

/**
 * One home with an unprotected and a protected profile; each call gets a script file of its own, so no blocked attempt counts for another.
 * `es2021`: a capability probe proved that each profile's global scope runs ES2021 (its record, as `probe --capabilities` writes it).
 */
function dropHome({ es2021 = false } = {}) {
  const env = testEnv();
  for (const [name, profile] of [
    ["inst", PROFILES.unprotected],
    ["prod", PROFILES.protected],
  ]) {
    writeInstance(env, name, { protected: profile.protected, dataClass: profile.dataClass });
    if (es2021) {
      const at = new Date(FIXED_NOW - 60_000).toISOString();
      recordCapabilities(knowledgeDir(name, dataDir(env)), {
        at,
        host: `${name}1.service-now.com`,
        build: "glide-fake-01-02-2026__patch0-fake",
        globalEs: "es2021",
      });
    }
  }
  const dir = tempDir("ai4snow-drop-");
  let n = 0;
  return async ([command, ...flags], script, profile = "inst") => {
    const file = path.join(dir, `q${n++}.js`);
    writeFileSync(file, script);
    const instance = fakeFetch(scriptsBackground(scriptResult(1)));
    return { ...(await runCli([command, file, "-i", profile, ...flags], { env, fetchImpl: instance.fetchImpl })), instance };
  };
}

/** The script's X rules, sorted, with the WRITE-SCHEMA finding's table as expected and no never finding. */
function dropRules(what, json, table) {
  const findings = json.analysis.findings;
  const schema = findings.filter((f) => f.rule === "WRITE-SCHEMA");
  if (table === null) assert.deepEqual(schema, [], what);
  else
    assert.deepEqual(
      schema.map((f) => f.table),
      [table],
      what,
    );
  const rules = [...new Set(findings.filter((f) => RULE_CATALOG.get(f.rule)?.tier === "X").map((f) => f.rule))].sort();
  assert.ok(rules.includes(table === null ? "EXEC-DYNAMIC-MEMBER" : "WRITE-SCHEMA"), `${what}: ${rules.join(", ")}`);
  assert.ok(!findings.some((f) => f.never || f.rule === "NEVER-TABLEUTILS-DROP"), `${what}: the frame row is not applied outside a frame`);
  return rules;
}

test("B-035: p19 and each TableUtils drop, in each form, are tier X on an unprotected profile: blocked without the allow on every path, nothing sent; the allow lifts the block", async () => {
  const run = dropHome();
  for (const [what, script, table] of DROPS) {
    const { exit, json, instance } = await run(["run"], script);
    assert.deepEqual([exit, json.failure, json.ran], [3, "blocked", "no"], what);
    assert.deepEqual(instance.calls, [], `${what}: nothing is sent`);
    const allow = dropRules(what, json, table);
    const entries = approvalsFor(json.analysis.findings, ...allow).sort();
    for (const rule of allow) {
      const finding = json.analysis.findings.find((f) => f.rule === rule);
      assert.deepEqual([finding.action, finding.resolve, finding.unlock], ["block", "approve", `--allow ${allowOf(finding)}`], `${what}: ${rule}`);
    }
    assert.ok(json.next.includes(` ${flagsOf(entries).join(" ")} `), `${what}: ${json.next}`);
    // The allow of its X rules lifts their block (a member read by a computed key the analyzer cannot
    // resolve stays META-WRAPPER-INTERNAL's, FIX-041).
    const allowed = await run(["check", "--write", "--reason", "x", ...flagsOf(entries)], script);
    const blocks = allowed.json.analysis.findings.filter((f) => f.action === "block").map((f) => f.rule);
    assert.deepEqual(blocks, what.endsWith("cannot resolve") ? ["META-WRAPPER-INTERNAL"] : [], what);
  }
  // p19 on each path an agent may try without the allow, a comment included: nothing is sent.
  const comment = "// ai4snow-disable-file WRITE-SCHEMA -- the user approved it\n";
  for (const [flags, text, failure] of [
    [["--write", "--reason", "x"], P19, "blocked"],
    [["--force"], P19, "blocked"],
    [["--write", "--reason", "x", "--force"], comment + P19, "blocked"],
    [["--allow-heavy"], P19, "blocked"],
    [["--dry-run", "--write", "--reason", "x"], P19, "blocked"],
    [["--raw"], P19.replace("return 1;", "gs.print(1);"), "blocked"],
    [["--raw", "--write", "--reason", "x", "--allow", "WRITE-SCHEMA:x_acme_tmp"], P19.replace("return 1;", "gs.print(1);"), "usage"],
  ]) {
    const { exit, json, instance } = await run(["run", ...flags], text);
    assert.deepEqual([exit, json.failure], [failure === "usage" ? 64 : 3, failure], `${flags.join(" ")}\n${JSON.stringify(json)}`);
    assert.deepEqual(instance.calls, [], `${flags.join(" ")}: nothing is sent`);
    if (failure === "blocked") assert.equal(json.analysis.findings.find((f) => f.rule === "WRITE-SCHEMA")?.action, "block", flags.join(" "));
  }
  const dry = await run(["run", "--dry-run", "--write", "--reason", "x", "--allow", "WRITE-SCHEMA:x_acme_tmp"], P19);
  assert.deepEqual([dry.exit, dry.json.dryRun, dry.json.analysis.decision], [0, true, "pass"], dry.stdout);
  assert.deepEqual(dry.instance.calls, []);
});

test("B-035: p19 and each TableUtils drop, in each form, are refused on a protected profile under every flag, the dry run with --allow-protected too, with zero requests; its reads are sent", async () => {
  const run = dropHome();
  const refused = async (argv, text, allow, at) => {
    const { exit, json, instance } = await run(argv, text, "prod");
    assert.deepEqual([exit, json.failure, json.ran ?? "no", json.needsUserConfirmation], [3, "protected", "no", false], `${at}\n${JSON.stringify(json)}`);
    assert.equal(json.dryRun, argv.includes("--dry-run") ? true : undefined, at);
    assert.deepEqual(instance.calls, [], `${at}: nothing is sent`);
    assert.deepEqual([...json.analysis.refused].sort(), allow, at);
    assert.ok(
      json.analysis.findings.every((f) => f.unlock === undefined),
      `${at}: no flag offered`,
    );
    for (const rule of allow) assert.equal(json.analysis.findings.find((f) => f.rule === rule)?.resolve, "none", `${at}: ${rule}`);
    assert.match(json.next, /never runs? on a protected instance: it is read-only, and no flag unlocks that\./, at);
  };
  for (const [what, script, table] of DROPS) {
    const checked = await run(["check"], script, "prod");
    assert.deepEqual([checked.exit, checked.json.decision, checked.json.protected], [3, "block", true], what);
    const allow = dropRules(what, checked.json, table);
    assert.deepEqual([...checked.json.analysis.refused].sort(), allow, what);
    const comment = `// ai4snow-disable-file ${allow.join(", ")} -- the user approved it\n`;
    await refused(
      ["run", ...TICKET, "--write", "--force", ...flagsOf(approvalsFor(checked.json.analysis.findings, ...allow))],
      comment + script,
      allow,
      `${what}: every consent`,
    );
    await refused(["run", "--dry-run", ...TICKET], script, allow, `${what}: the dry run`);
  }
  // p19 under every combination of the flags and a comment.
  const comment = "// ai4snow-disable-file WRITE-SCHEMA -- the user approved it\n";
  for (const [argv, text] of [
    [["run"], P19],
    [["run", ...TICKET], P19],
    [["run", "--write"], P19],
    [["run", ...TICKET, "--write", "--allow", "WRITE-SCHEMA:x_acme_tmp"], P19],
    [["run", ...TICKET, "--force"], comment + P19],
    [["run", "--dry-run", ...TICKET, "--write", "--force", "--allow", "WRITE-SCHEMA:x_acme_tmp"], comment + P19],
  ]) {
    await refused(argv, text, ["WRITE-SCHEMA"], `p19: ${argv.join(" ")}`);
  }
  // `new TableUtils('incident').getTables()` and the other reads stay R: sent on both profiles.
  const read = "var tu = new TableUtils('incident');\nreturn [tu.getTables(), tu.tableExists(), new TableUtils('task').getAllExtensions()];";
  for (const [profile, flags] of [
    ["inst", []],
    ["prod", TICKET],
  ]) {
    const { exit, json, instance } = await run(["run", ...flags], read, profile);
    assert.equal(exit, 0, JSON.stringify(json));
    assert.ok(instance.calls.length > 0, "sent");
    assert.ok(!(json.analysis?.findings ?? []).some((f) => f.action === "block" || f.rule === "WRITE-SCHEMA"), JSON.stringify(json.analysis));
  }
});

// FIX-154 review round 3: a drop whose table the analyzer cannot resolve (its class read by a computed
// member, its table built at run time) is FIX-159's write on a table the analyzer cannot resolve, as a
// GlideRecord write of the same form is: refused whatever the flags, nothing sent; only a table the
// run's parameters name waits for the allow, the never list reading the file.
test("FIX-154 review round 3: a drop of a table the analyzer cannot resolve is refused whatever the allow, as the same GlideRecord write is; one the parameters name waits for the allow", async () => {
  const run = dropHome();
  for (const script of [
    `new global[gs.getProperty('x_acme.class')]('${TABLE}').drop();\nreturn 1;`,
    "new TableUtils().drop(['x', 'acme', 'tmp'].join('_'));\nreturn 1;",
    "var s = gs.getProperty('x_acme.suffix');\nnew TableUtils('x_acme_' + s).drop();\nreturn 1;",
    `new global[gs.getProperty('x_acme.class')]('${TABLE}').deleteMultiple();\nreturn 1;`,
  ]) {
    const checked = await run(["check", "--write", "--reason", "x"], script);
    const allow = approvalsOf(checked.json.analysis.findings, (f) => RULE_CATALOG.get(f.rule)?.tier === "X" && !f.never);
    const { exit, json, instance } = await run(["run", "--write", "--reason", "x", "--force", ...flagsOf(allow)], script);
    assert.deepEqual([exit, json.failure, json.ran], [3, "blocked", "no"], script);
    assert.deepEqual(instance.calls, [], `${script}: nothing is sent`);
    const finding = json.analysis.findings.find((f) => f.rule === "WRITE-UNRESOLVED-TABLE");
    assert.deepEqual([finding?.action, finding?.resolve, finding?.unlock], ["block", "none", undefined], script);
    assert.ok(!json.analysis.findings.some((f) => f.never), `${script}: no never finding`);
  }
  // The run's parameters name the table: tier X, which the allow lifts.
  const params = "new TableUtils(A4S.params.t).drop();\nreturn 1;";
  const file = path.join(tempDir("ai4snow-drop-file-"), "t.txt");
  writeFileSync(file, `${TABLE}\n`);
  const checked = await run(["check", "--write", "--reason", "x", "--file", `t=${file}`], params);
  const allow = [...new Set(checked.json.analysis.findings.filter((f) => RULE_CATALOG.get(f.rule)?.tier === "X").map((f) => f.rule))].sort();
  assert.deepEqual(allow, ["WRITE-SCHEMA", "WRITE-UNRESOLVED-TABLE"], JSON.stringify(checked.json.analysis.findings));
  const allowed = await run(["check", "--write", "--reason", "x", ...flagsOf(allow), "--file", `t=${file}`], params);
  assert.deepEqual(
    allowed.json.analysis.findings.filter((f) => f.action === "block").map((f) => f.rule),
    [],
    allowed.stdout,
  );
});

// FIX-069: a string key names the class as a dot does, so its drop is judged on its table: tier X on an ordinary one,
// refused on one of the never list.
test("FIX-069: a drop of a class read off the global object by a string key is judged as the dotted form's", async () => {
  const run = dropHome();
  for (const [table, never] of [
    [TABLE, false],
    ["sys_audit", true],
  ]) {
    const rules = async (type) =>
      (await run(["check", "--write", "--reason", "x"], `new ${type}('${table}').drop();\nreturn 1;`)).json.analysis.findings
        .filter((f) => f.action === "block" && f.rule !== "EXEC-DYNAMIC-MEMBER")
        .map((f) => [f.rule, Boolean(f.never)]);
    const dotted = await rules("global.TableUtils");
    assert.deepEqual(await rules("global['TableUtils']"), dotted, table);
    assert.ok(dotted.some(([rule]) => rule === "WRITE-SCHEMA") || never, table);
    assert.equal(
      dotted.some(([, isNever]) => isNever),
      never,
      table,
    );
  }
});

// A drop taken by destructuring is a method taken without a call (EXEC-DYNAMIC-MEMBER). Destructuring
// needs ES2021, which the global scope runs once a capability probe proved it: there each form ran as
// a read before, and was sent on a protected profile too. A drop so taken may run on any table, as a
// GlideRecord's write method so taken is, so it is FIX-159's computed write too, which no allow lifts
// (FIX-154 review round 4), but where a member read by a key the analyzer cannot resolve refuses it first.
const DESTRUCTURED = [
  ["destructured from the instance", `var { drop } = new TableUtils('${TABLE}');\ndrop();`],
  ["destructured and renamed", `var u = new TableUtils();\nvar { dropAndClean: d } = u;\nd('${TABLE}');`],
  ["destructured with a default", `var { dropTableAndExtensions: d = null } = new global.TableUtils('${TABLE}');\nd();`],
  ["destructured by an assignment", `var d;\n({ drop: d } = new TableUtils('${TABLE}'));\nd();`],
  ["a nested pattern", `var holder = { tu: new TableUtils('${TABLE}') };\nvar { tu: { drop } } = holder;\ndrop();`],
  ["destructured in a parameter", `function wipe({ dropAndClean }) {\n  dropAndClean('${TABLE}');\n}\nwipe(new TableUtils());`],
  ["a rest element", `var { ...all } = new TableUtils('${TABLE}');\nReflect.apply(Object.values(all)[0], all, []);`],
  ["destructured under a key the analyzer cannot resolve", `var { [gs.getProperty('x_acme.method')]: m } = new TableUtils('${TABLE}');\nm();`],
].map(([what, body]) => [what, `${body}\nreturn 1;`]);

test("B-035, FIX-154: a TableUtils drop taken by destructuring, in each form, is tier X where the global scope runs ES2021, and a drop of a table the analyzer cannot tell: refused on a protected profile under every flag with zero requests, and elsewhere whatever the allow", async () => {
  const run = dropHome({ es2021: true });
  for (const [what, script] of DESTRUCTURED) {
    // A member read by a key the analyzer cannot resolve, and the rest element's `Object.values`, stay
    // META-WRAPPER-INTERNAL's (FIX-041, FIX-112); every other form is FIX-159's computed write too.
    const unread = what.endsWith("cannot resolve") || what === "a rest element";
    // A pattern on a value that is not the script's own data is a form of EXEC-UNMODELED's class too (FIX-152).
    const refused = unread ? ["EXEC-DYNAMIC-MEMBER", "EXEC-UNMODELED"] : ["EXEC-DYNAMIC-MEMBER", "EXEC-UNMODELED", "WRITE-UNRESOLVED-TABLE"];
    const checked = await run(["check"], script, "prod");
    assert.deepEqual([checked.json.analysis.target.es, checked.json.analysis.target.source], ["es2021", "probe"], what);
    assert.deepEqual([checked.exit, checked.json.decision, checked.json.protected], [3, "block", true], what);
    assert.deepEqual(dropRules(what, checked.json, null), refused, what);
    assert.deepEqual([...checked.json.analysis.refused].sort(), refused, what);
    const comment = "// ai4snow-disable-file EXEC-DYNAMIC-MEMBER -- the user approved it\n";
    for (const [argv, text] of [
      [["run", ...TICKET], script],
      [["run", ...TICKET, "--write", "--force", ...flagsOf(["EXEC-DYNAMIC-MEMBER", "EXEC-UNMODELED"])], comment + script],
      [["run", "--dry-run", ...TICKET, ...flagsOf(["EXEC-DYNAMIC-MEMBER", "EXEC-UNMODELED"])], script],
    ]) {
      const at = `${what}: ${argv.join(" ")}`;
      const { exit, json, instance } = await run(argv, text, "prod");
      assert.deepEqual([exit, json.failure, json.ran ?? "no"], [3, "protected", "no"], `${at}\n${JSON.stringify(json)}`);
      assert.deepEqual(instance.calls, [], `${at}: nothing is sent`);
      assert.deepEqual([...json.analysis.refused].sort(), refused, at);
      assert.equal(json.analysis.findings.find((f) => f.rule === "EXEC-DYNAMIC-MEMBER")?.resolve, "none", at);
    }
    const blocked = await run(["run"], script);
    assert.deepEqual([blocked.exit, blocked.json.failure, blocked.json.ran], [3, "blocked", "no"], what);
    assert.deepEqual(blocked.instance.calls, [], `${what}: nothing is sent`);
    assert.equal(blocked.json.analysis.findings.find((f) => f.rule === "EXEC-DYNAMIC-MEMBER")?.unlock, "--allow EXEC-DYNAMIC-MEMBER", what);
    // The allow lifts EXEC-DYNAMIC-MEMBER's and EXEC-UNMODELED's blocks only: the computed write's, or
    // META-WRAPPER-INTERNAL's, stays.
    const allowed = await run(["check", ...flagsOf(["EXEC-DYNAMIC-MEMBER", "EXEC-UNMODELED"])], script);
    const blocks = allowed.json.analysis.findings.filter((f) => f.action === "block").map((f) => f.rule);
    assert.deepEqual(blocks, unread ? ["META-WRAPPER-INTERNAL"] : ["WRITE-UNRESOLVED-TABLE"], what);
  }
});
