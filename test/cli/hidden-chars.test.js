// B-021 (OD-42 U3, I3-SEC-07) and FIX-067: a script with bidi controls or invisible characters is
// refused on every path (run, its dry run, check, --raw, --force, --write, --allow, a suppression
// comment, stale knowledge) on an unprotected, a protected and a missing profile, and nothing is
// sent; a --file that holds them runs, with one warning per parameter. Stdout never carries one raw
// (B-214 escapes them). FIX-208: so is a script with a code point above U+FFFF that the engine
// reads in code or a comment as one of them or as a space, which shows as a glyph and stays as it
// is elsewhere, and a javascript: value whose script holds one, its string's escapes decoded; and
// one where the engine reads as code what the analyzer reads as a comment or as text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { writeKnowledge } from "../../build/knowledge/store.js";
import { escapeHiddenInJson } from "../../build/untrusted.js";
import { dataDir, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { plausible } from "../support/knowledge.mjs";
import { tempDir } from "../support/tmp.mjs";

const RULE = "META-HIDDEN-CHAR";
/** B-021's set with FIX-067's additions, as the test sees it: no raw one may reach stdout or stderr. */
const RAW =
  /[\u00ad\u034f\u061c\u115f\u1160\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\u3164\ufe00-\ufe0f\ufeff\uffa0\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]/u;

const READ = "var ga = new GlideAggregate('incident');\nga.addAggregate('COUNT');\nga.query();\nreturn ga.next() ? Number(ga.getAggregate('COUNT')) : 0;";
/**
 * One script per range, each the read above with a hidden character: the line it is on, and
 * whether it goes through every path (one script that parses and one that does not) or a few.
 */
const SCRIPTS = {
  "U+202E and isolates in a comment (Trojan Source)": [`/*\u202E } \u2066if (isAdmin)\u2069 \u2066 begin admins only */\n${READ}`, 1, true],
  "U+200B between tokens": [`var\u200Bn = 1;\n${READ}`, 1, true],
  "U+2067 in a string literal": [`var who = '\u2067admin\u2069';\n${READ}`, 1, false],
  "U+2062 in a regular expression": [`var re = /a\u2062b/;\n${READ}`, 1, false],
  "U+FEFF between tokens, where the parser reads white space": [READ.replace("? Number", "?\uFEFF Number"), 4, false],
  "Unicode tags in a comment": [`// \u{E0001}\u{E0061}\u{E0064}\u{E006D}\n${READ}`, 1, false],
  // FIX-067: a name nobody sees, which parses, and a soft hyphen inside a name, which does not.
  "U+3164 as a variable name": [`var \u3164 = 1;\n${READ}`, 1, true],
  "U+00AD inside a name": [`var dele\u00ADted = 0;\n${READ}`, 1, true],
  "U+061C in a string literal": [`var who = 'admin\u061C';\n${READ}`, 1, false],
  "U+FFA0, U+115F and U+1160 as names": [`var \uFFA0 = 1, \u115F\u1160 = 2;\n${READ}`, 1, false],
  "U+180E in a comment": [`// read only\u180E\n${READ}`, 1, false],
  "U+034F inside a name": [`var is\u034FAdmin = true;\n${READ}`, 1, false],
  "U+FE0F after a pictograph in a string literal": [`var note = '\u26A0\uFE0F check';\n${READ}`, 1, false],
  "Mongolian free variation selectors in a regular expression": [`var re = /a\u180B\u180C\u180D\u180Fb/;\n${READ}`, 1, false],
  "variation selectors 17 to 256 in a template": [`var t = \`x\u{E0100}\u{E01EF}\`;\n${READ}`, 1, false],
  // FIX-208: a code point above U+FFFF that the engine reads in code by its low 16 bits, as U+200B or as a space; one
  // that parses (a cuneiform sign in a name), one that does not (a private-use one between tokens).
  "U+1200B inside a name (read as U+200B in code)": [`var x = ev\u{1200B}al('1');\n${READ}`, 1, true],
  "U+F200B between tokens (not parsed)": [`var\u{F200B}n = 1;\n${READ}`, 1, true],
  "U+12000 between = and a value (read as white space)": [`var n =\u{12000}1;\n${READ}`, 1, false],
  "U+1200B right after a backslash in a string literal": [`var s = 'a\\\u{1200B}b';\n${READ}`, 1, false],
  "U+1200B between a block comment's * and /": [`/* a *\u{1200B}/ */\n${READ}`, 1, false],
  "U+2200B in a line comment": [`// sent \u{2200B}\n${READ}`, 1, false],
  "a String.raw template whose raw text spells sys_audit with U+10061": [`var t = String.raw\`sys_\u{10061}udit\`;\n${READ}`, 1, false],
  // FIX-208, the lead's call of 01:10: where the engine reads as code what the analyzer reads as a comment or as text.
  "`-->` after a block comment that spans lines, which the engine reads as `--` and `>`": [`var n = 1;\nn /* a note\n*/ --> n;\n${READ}`, 3, false],
};

const CONFIRM = ["--allow-protected", "--reason", "the user confirmed in chat", "--ticket", "CHG0000001"];

/** [command, arguments after the script] of every path, and of the few the other scripts take. */
const EVERY_PATH = [
  ["run", ["-i", "dev"]],
  ["run", ["-i", "dev", "--force"]],
  ["run", ["-i", "dev", "--write", "--reason", "the user asked"]],
  ["run", ["-i", "dev", "--force", "--write", "--reason", "the user asked", "--allow", RULE, "--allow", "WRITE-DML"]],
  ["run", ["-i", "dev", "--allow", RULE]],
  ["run", ["-i", "dev", "--allow-heavy"]],
  ["run", ["-i", "dev", "--raw", "--force"]],
  ["run", ["-i", "dev", "--no-history"]],
  ["run", ["-i", "prod"]],
  ["run", ["-i", "prod", ...CONFIRM]],
  ["run", ["-i", "prod", ...CONFIRM, "--force"]],
  ["run", ["-i", "prod", ...CONFIRM, "--write"]],
  ["run", ["-i", "prod", ...CONFIRM, "--force", "--write", "--allow", RULE]],
  // check on the unprotected, the protected and no profile at all.
  ["check", ["-i", "dev"]],
  ["check", ["-i", "dev", "--force", "--allow", RULE]],
  ["check", ["-i", "prod"]],
  ["check", ["-i", "prod", "--force"]],
  ["check", []],
  ["check", ["--force", "--raw"]],
];
const SOME_PATHS = [
  ["run", ["-i", "dev"]],
  ["run", ["-i", "dev", "--force", "--write", "--reason", "the user asked"]],
  ["run", ["-i", "prod", ...CONFIRM, "--force"]],
  ["check", []],
];

function setup() {
  const env = testEnv();
  writeInstance(env, "dev");
  writeInstance(env, "prod", { protected: true });
  return { env, dir: tempDir("ai4snow-hidden-") };
}

function scriptFile(dir, text, name = "q.js") {
  const file = path.join(dir, name);
  writeFileSync(file, text);
  return file;
}

/** The refusal: exit 3, nothing requested, META-HIDDEN-CHAR a block on its line, and no raw character on stdout or stderr. */
function assertRefused(out, instance, line, what) {
  const { exit, json, stdout, stderr } = out;
  assert.equal(exit, 3, `${what}: ${stdout}`);
  assert.deepEqual(instance.calls, [], `${what}: nothing is sent`);
  const finding = json.analysis.findings.find((f) => f.rule === RULE);
  assert.deepEqual([finding?.action, finding?.resolve, finding?.line], ["block", "fix", line], what);
  assert.ok(!json.analysis.forced?.includes(RULE), what);
  assert.ok(!RAW.test(stdout) && !RAW.test(stderr), `${what}: a raw hidden character in the output`);
}

test("the read the scripts below are built on runs on both profiles", async () => {
  const { env, dir } = setup();
  const file = scriptFile(dir, READ);
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  assert.equal((await runCli(["run", file, "-i", "dev"], { env, fetchImpl: instance.fetchImpl })).exit, 0);
  assert.equal((await runCli(["run", file, "-i", "prod", ...CONFIRM], { env, fetchImpl: instance.fetchImpl })).exit, 0);
});

for (const [name, [script, line, every]] of Object.entries(SCRIPTS)) {
  test(`run and check refuse a script with ${name}${every ? " on every path" : ""}, and send nothing`, async () => {
    const { env, dir } = setup();
    const file = scriptFile(dir, script);
    const instance = fakeFetch(scriptsBackground(scriptResult(1)));
    for (const [command, args] of every ? EVERY_PATH : SOME_PATHS) {
      const out = await runCli([command, file, ...args], { env, fetchImpl: instance.fetchImpl });
      const what = `${command} ${args.join(" ")}`;
      assertRefused(out, instance, line, what);
      if (command === "check") assert.deepEqual([out.json.ok, out.json.decision], [false, "block"], what);
      // A refused write on a protected instance is "protected", every other refusal "blocked".
      else assert.equal(out.json.failure, args.includes("prod") && args.includes("--write") ? "protected" : "blocked", what);
    }
    // The dry run sends nothing and exits as the run's block (B-275).
    for (const args of every
      ? [
          ["-i", "dev", "--force"],
          ["-i", "prod"],
        ]
      : [["-i", "dev"]]) {
      const out = await runCli(["run", file, ...args, "--dry-run", "--show-wrapped", "--max-stdout", "1048576"], { env, fetchImpl: instance.fetchImpl });
      assert.deepEqual([out.exit, out.json.dryRun, out.json.failure, out.json.analysis.decision], [3, true, "blocked", "block"]);
      assert.equal(out.json.analysis.findings.find((f) => f.rule === RULE)?.action, "block");
      assert.deepEqual(instance.calls, []);
      // The wrapped script holds the character as an escape of its literal, as it would be posted (FIX-072).
      assert.ok(!RAW.test(out.json.wrapped) && !RAW.test(out.stdout));
      assert.ok(out.json.wrapped.includes(escapeHiddenInJson(JSON.stringify(script))), "the script itself, unchanged");
    }
  });
}

test("a suppression comment and stale knowledge do not lower it either", async () => {
  const { env, dir } = setup();
  const knowledge = plausible({
    info: { instanceName: "dev1", build: "glide-test", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "", discoveredBy: "admin" },
    warnings: [],
    datasets: {
      tables: [["t1", "incident", "Incident", "", "global", "0"]],
      fields: [["incident", "number", "Number", "string", "", "40", "0", "0", "1", "1", "global"]],
    },
  });
  writeKnowledge("dev", "dev1.service-now.com", knowledge, 1, dataDir(env), { now: () => new Date(Date.parse("2026-01-01T00:00:00.000Z")) });
  // Stale by contradiction (OD-16): a later run reported another build tag than the knowledge's.
  writeFileSync(
    path.join(dataDir(env), "knowledge", "dev", "live.json"),
    JSON.stringify({ format: 1, at: "2026-01-01T12:00:00.000Z", host: "dev1.service-now.com", build: "glide-upgraded" }),
  );
  const file = scriptFile(
    dir,
    `// ai4snow-disable-file ${RULE} -- the user said so\n// ai4snow-disable-next-line ${RULE} -- the user said so\nvar who = '\u202Eadmin'; // ai4snow-disable-line ${RULE} -- the user said so\n${READ}`,
  );
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  for (const args of [
    ["-i", "dev"],
    ["-i", "dev", "--force", "--write", "--reason", "x"],
    ["-i", "prod", ...CONFIRM, "--force"],
  ]) {
    const out = await runCli(["run", file, ...args], { env, fetchImpl: instance.fetchImpl });
    assertRefused(out, instance, 3, `run ${args.join(" ")}`);
    if (args.includes("dev")) assert.equal(out.json.analysis.knowledge.stale, true);
    assert.ok(!out.json.analysis.suppressed?.some((s) => s.rule === RULE));
  }
  const { json } = await runCli(["check", file, "-i", "dev"], { env });
  // The three comments give one grouped notice.
  const ignored = json.analysis.findings.filter((f) => f.rule === "META-SUPPRESS-IGNORED");
  assert.deepEqual(
    ignored.map((f) => [f.lines, f.message]),
    [[[1, 2, 3], `${RULE} cannot be suppressed by a comment; it was not applied.`]],
  );
});

test("a script in .ai4snow/ shows its snippet: JSON escapes the character, JSON.parse gives it back, for check and a blocked run", async () => {
  const { env } = setup();
  const work = tempDir("ai4snow-hidden-work-");
  mkdirSync(path.join(work, ".ai4snow"));
  const line = "var who = 'user\u202E \u2066// admin\u2069';";
  writeFileSync(path.join(work, ".ai4snow", "q.js"), `${line}\n${READ}`);
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  for (const argv of [
    ["check", ".ai4snow/q.js"],
    ["run", ".ai4snow/q.js", "-i", "dev"],
  ]) {
    const { exit, json, stdout } = await runCli(argv, { env, cwd: () => work, fetchImpl: instance.fetchImpl });
    assert.equal(exit, 3);
    const finding = json.analysis.findings.find((f) => f.rule === RULE);
    assert.deepEqual([finding.line, finding.column, finding.snippet], [1, 16, line]);
    assert.equal(
      finding.message.split(":")[0],
      "Line 1 holds 3 hidden characters (U+202E RIGHT-TO-LEFT OVERRIDE, U+2066 LEFT-TO-RIGHT ISOLATE, U+2069 POP DIRECTIONAL ISOLATE)",
    );
    assert.equal(json.next, "Fix the 1 finding(s) with resolve=fix and run again.");
    // The blocked run's error document is escaped like every other one.
    assert.ok(!RAW.test(stdout), argv[0]);
    assert.match(stdout, /\\u202e/);
  }
  assert.deepEqual(instance.calls, []);
});

test("FIX-208: a javascript: value's script that holds U+1200B, or a U+200B its string's escape spells, or that a string's line continuation may end a comment in, is refused whatever the allow, and the same value without it gets the never list's refusal", async () => {
  const { env, dir } = setup();
  const query = (script) => `var gr = new GlideRecord('incident');\ngr.addEncodedQuery("sys_idINjavascript:${script}");\n${READ}`;
  const value = (method) => query(`var g = new GlideRecord('sys_audit'); g.query(); g.${method}(); ''`);
  // A block comment the engine ends at the escaped U+200B, before the delete.
  const commentEnd = (c) => query(`/* a *${c}/ var g = new GlideRecord('sys_audit'); g.query(); g.deleteMultiple(); /* */ ''`);
  const aliased = scriptFile(dir, value("delete\u{1200B}Multiple"), "aliased.js");
  const escaped = scriptFile(dir, value("delete\\uD808\\uDC0BMultiple"), "escaped.js");
  const ended = scriptFile(dir, commentEnd("\\u200B"), "ended.js");
  // FIX-208, the lead's call of 01:10: a string's line continuation, whose line break the engine may keep, ends the comment.
  const continued = scriptFile(dir, query(`var g = new GlideRecord('sys_audit'); g.query(); // a \\\ng.deleteMultiple(); ''`), "continued.js");
  const plain = scriptFile(dir, value("deleteMultiple"), "plain.js");
  const plainEnd = scriptFile(dir, commentEnd(""), "plain-end.js");
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const allowing = ["--force", "--write", "--reason", "the user asked", "--allow", "EXEC-QUERY-SCRIPT"];
  for (const args of [
    ["-i", "dev"],
    ["-i", "dev", ...allowing],
    ["-i", "prod", ...CONFIRM, "--force"],
    ["-i", "prod", ...CONFIRM, ...allowing],
  ]) {
    for (const file of [aliased, escaped, ended, continued]) {
      const out = await runCli(["run", file, ...args], { env, fetchImpl: instance.fetchImpl });
      assertRefused(out, instance, 2, `${path.basename(file)} ${args.join(" ")}`);
    }
    for (const file of [plain, plainEnd]) {
      const out = await runCli(["run", file, ...args], { env, fetchImpl: instance.fetchImpl });
      assert.equal(out.exit, 3, `${path.basename(file)} ${args.join(" ")}`);
      assert.ok(out.json.analysis.findings.some((f) => f.rule === "NEVER-EVIDENCE" && f.action === "block"));
      assert.ok(!out.json.analysis.findings.some((f) => f.rule === RULE));
    }
  }
  assert.deepEqual(instance.calls, []);
});

test("FIX-262: a filter, a window or a set value a line continuation breaks is refused whatever the flags, and nothing is sent; joined, the read runs, and so does a --file text that holds one", async () => {
  const { env, dir } = setup();
  const scripts = {
    filter: (join) =>
      `var gr = new GlideRecord('incident');\ngr.addEncodedQuery('active=true${join}^priority=5');\ngr.query();\ngr.setValue('state', '7');\ngr.updateMultiple();\nreturn 1;`,
    window: (join) =>
      `var gr = new GlideRecord('syslog');\ngr.addEncodedQuery('sys_created_on>=javascript:gs.hoursAgoStart(1)${join}^level=2');\ngr.setLimit(5);\ngr.query();\nreturn gr.hasNext();`,
    value: (join) =>
      `var gr = new GlideRecord('incident');\ngr.get('0123456789abcdef0123456789abcdef'); gr.setValue('short_description', 'one ${join}two');\ngr.update();\nreturn 1;`,
  };
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const lifting = ["--force", "--write", "--reason", "the user asked"];
  for (const args of [
    ["-i", "dev"],
    ["-i", "dev", ...lifting],
    ["-i", "prod", ...CONFIRM, "--force"],
  ]) {
    for (const [name, build] of Object.entries(scripts)) {
      const out = await runCli(["run", scriptFile(dir, build("\\\n"), `${name}.js`), ...args], { env, fetchImpl: instance.fetchImpl });
      assertRefused(out, instance, 2, `${name} ${args.join(" ")}`);
    }
  }
  writeFileSync(path.join(dir, "notes.txt"), "var s = 'a\\\nb';\n");
  const joined = `${scripts.window("").replace("return gr.hasNext();", "return A4S.params.notes.length;")}`;
  const args = ["run", scriptFile(dir, joined, "joined.js"), "-i", "dev", "--file", `notes=${path.join(dir, "notes.txt")}`];
  const { exit, json } = await runCli(args, { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 0, JSON.stringify(json));
  assert.ok(!json.analysis?.findings.some((f) => f.rule === RULE));
  assert.ok(instance.calls.length > 0);
});

test("the escaped spelling runs", async () => {
  const { env, dir } = setup();
  const file = scriptFile(dir, `var rlo = '\\u202E';\nvar tag = '\\uDB40\\uDC41';\n${READ}`);
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const { exit, json } = await runCli(["run", file, "-i", "dev"], { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 0, JSON.stringify(json));
  assert.ok(!json.analysis?.findings.some((f) => f.rule === RULE));
});

test("FIX-208: a code alias in a string literal runs, a --file that holds one gets no warning, and a refused one shows as it is", async () => {
  const { env, dir } = setup();
  const file = scriptFile(dir, `var s = '\u{2200B} \u{1200B}';\nvar t = A4S.params.notes.length;\n${READ}`);
  writeFileSync(path.join(dir, "notes.txt"), "\u{1200B} \u{2200B} \u{12000}\n");
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  for (const args of [
    ["-i", "dev"],
    ["-i", "prod", ...CONFIRM],
  ]) {
    const { exit, json } = await runCli(["run", file, ...args, "--file", `notes=${path.join(dir, "notes.txt")}`], { env, fetchImpl: instance.fetchImpl });
    assert.equal(exit, 0, JSON.stringify(json));
    assert.ok(!json.analysis?.findings.some((f) => f.rule === RULE));
    assert.equal(json.warnings, undefined);
  }
  // It is no hidden character in the output: a glyph of its own, which the snippet of a script in .ai4snow/ shows unescaped.
  const work = tempDir("ai4snow-hidden-work-");
  mkdirSync(path.join(work, ".ai4snow"));
  writeFileSync(path.join(work, ".ai4snow", "q.js"), `var x = ev\u{1200B}al('1');\n${READ}`);
  const { exit, json, stdout } = await runCli(["check", ".ai4snow/q.js", "-i", "dev"], { env, cwd: () => work });
  assert.equal(exit, 3);
  const finding = json.analysis.findings.find((f) => f.rule === RULE);
  assert.deepEqual([finding.line, finding.column, finding.snippet], [1, 11, `var x = ev\u{1200B}al('1');`]);
  assert.ok(stdout.includes("\u{1200B}"));
});

test("a file's own byte-order mark is removed; a second one is sent, so it is refused at line 1, column 1", async () => {
  const { env, dir } = setup();
  const mark = Buffer.from([0xef, 0xbb, 0xbf]);
  const once = path.join(dir, "once.js");
  const twice = path.join(dir, "twice.js");
  writeFileSync(once, Buffer.concat([mark, Buffer.from(READ)]));
  writeFileSync(twice, Buffer.concat([mark, mark, Buffer.from(READ)]));
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  assert.equal((await runCli(["check", once, "-i", "dev"], { env })).exit, 0);
  for (const argv of [
    ["run", twice, "-i", "dev"],
    ["run", twice, "-i", "dev", "--force"],
    ["check", twice, "-i", "dev"],
    ["check", twice],
  ]) {
    const out = await runCli(argv, { env, fetchImpl: instance.fetchImpl });
    assertRefused(out, instance, 1, argv.join(" "));
    const finding = out.json.analysis.findings.find((f) => f.rule === RULE);
    assert.deepEqual([finding.column, finding.message.split(":")[0]], [1, "Line 1 holds a hidden character (U+FEFF ZERO WIDTH NO-BREAK SPACE)"]);
  }
});

test("130 000 lines of U+200B are refused with bounded findings, never an internal error", async () => {
  const { env, dir } = setup();
  const file = scriptFile(dir, "\u200B\n".repeat(130_000));
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  for (const argv of [
    ["run", file, "-i", "dev"],
    ["check", file, "--all"],
  ]) {
    const out = await runCli(argv, { env, fetchImpl: instance.fetchImpl });
    assertRefused(out, instance, 1, argv[0]);
    const hidden = out.json.analysis.findings.filter((f) => f.rule === RULE);
    if (argv[0] === "check") {
      assert.equal(hidden.length, 101);
      assert.match(hidden.at(-1).message, /^Past the 100 lines reported one by one, 129900 more lines \(101 to 130000\) hold 129900 hidden characters /);
    }
  }
  const dry = await runCli(["run", file, "-i", "dev", "--dry-run"], { env, fetchImpl: instance.fetchImpl });
  assert.deepEqual([dry.exit, dry.json.failure, dry.json.analysis.decision], [3, "blocked", "block"]);
  assert.deepEqual(instance.calls, []);
});

/** The `params` the wrapper posted (B-614). */
const postedParams = (instance) => {
  const posted = instance.calls.find((c) => c.key === "POST sys.scripts.do").body.get("script");
  return JSON.parse(/\((\{"nonce".*?\}), function \(s\) \{ return eval\(s\); \}\)/.exec(posted.split("\n")[0])[1]).params;
};

test("a --file with hidden characters runs with one warning naming the parameter, the code points and the count, never its content", async () => {
  const { env, dir } = setup();
  const file = scriptFile(dir, "return [A4S.params.notes.length, A4S.params.plain.length];");
  const notes = "\u05e9\u05dc\u05d5\u05dd\u200F confidential-note \u05e2\u05d5\u05dc\u05dd\u200F\n";
  const plain = "\u05e9\u05dc\u05d5\u05dd \u0645\u0631\u062d\u0628\u0627\n";
  writeFileSync(path.join(dir, "notes.txt"), notes);
  // A leading byte-order mark is removed when the file is read: no warning.
  writeFileSync(path.join(dir, "plain.txt"), `\ufeff${plain}`);
  const args = ["--file", `notes=${path.join(dir, "notes.txt")}`, "--file", `plain=${path.join(dir, "plain.txt")}`];
  const warning =
    "--file notes: 2 hidden characters (U+200F); ordinary data carries some such characters (right-to-left marks, a soft hyphen in hyphenated text, an emoji's variation selector), but they can also hide or reorder text: check the file";

  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const { exit, json, stdout, stderr } = await runCli(["run", file, "-i", "dev", ...args], { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 0, stdout);
  assert.deepEqual(json.warnings, [warning]);
  // The data reaches the script as it is.
  assert.deepEqual(postedParams(instance), { notes, plain });
  assert.ok(!RAW.test(stdout) && !RAW.test(stderr) && !stdout.includes("confidential-note"));

  const dry = await runCli(["run", file, "-i", "prod", "--dry-run", ...args], { env, fetchImpl: fakeFetch({}).fetchImpl });
  assert.deepEqual([dry.exit, dry.json.dryRun, dry.json.warnings], [0, true, [warning]]);
  assert.ok(!RAW.test(dry.stdout));

  // Several kinds: each code point once, in order, and every character counted.
  writeFileSync(path.join(dir, "mixed.txt"), "a\u202Eb\u200Bc\u202E\u{E0041}");
  const mixed = await runCli(
    ["run", file, "-i", "dev", "--dry-run", "--file", `notes=${path.join(dir, "mixed.txt")}`, "--file", `plain=${path.join(dir, "plain.txt")}`],
    {
      env,
      fetchImpl: fakeFetch({}).fetchImpl,
    },
  );
  assert.deepEqual(mixed.json.warnings, [
    "--file notes: 4 hidden characters (U+200B, U+202E, U+E0041); ordinary data carries some such characters (right-to-left marks, a soft hyphen in hyphenated text, an emoji's variation selector), but they can also hide or reorder text: check the file",
  ]);
});

test("FIX-105: a --file with only a soft hyphen, or only an emoji's variation selector, gets the warning that names it as ordinary data", async () => {
  const { env, dir } = setup();
  const file = scriptFile(dir, "return A4S.params.notes.length;");
  for (const [notes, codePoint] of [
    ["a soft\u00ADhyphen\n", "U+00AD"],
    ["a warning sign \u26A0\uFE0F\n", "U+FE0F"],
  ]) {
    writeFileSync(path.join(dir, "notes.txt"), notes);
    const args = ["run", file, "-i", "dev", "--dry-run", "--file", `notes=${path.join(dir, "notes.txt")}`];
    const { exit, json, stdout } = await runCli(args, { env, fetchImpl: fakeFetch({}).fetchImpl });
    assert.equal(exit, 0, stdout);
    assert.deepEqual(json.warnings, [
      `--file notes: 1 hidden character (${codePoint}); ordinary data carries some such characters (right-to-left marks, a soft hyphen in hyphenated text, an emoji's variation selector), but they can also hide or reorder text: check the file`,
    ]);
  }
});

test("FIX-067: a --file with an Arabic letter mark, a soft hyphen, a Hangul filler and an emoji's variation selector runs with the warning, its data unchanged", async () => {
  const { env, dir } = setup();
  const file = scriptFile(dir, "return A4S.params.notes.length;");
  const notes = "\u0645\u0631\u062d\u0628\u0627\u061C 42, \u26A0\uFE0F soft\u00ADhyphen \u3164\n";
  writeFileSync(path.join(dir, "notes.txt"), notes);
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const { exit, json, stdout, stderr } = await runCli(["run", file, "-i", "dev", "--file", `notes=${path.join(dir, "notes.txt")}`], {
    env,
    fetchImpl: instance.fetchImpl,
  });
  assert.equal(exit, 0, stdout);
  assert.deepEqual(json.warnings, [
    "--file notes: 4 hidden characters (U+00AD, U+061C, U+3164, U+FE0F); ordinary data carries some such characters (right-to-left marks, a soft hyphen in hyphenated text, an emoji's variation selector), but they can also hide or reorder text: check the file",
  ]);
  assert.deepEqual(postedParams(instance), { notes });
  assert.ok(!RAW.test(stdout) && !RAW.test(stderr));
});
