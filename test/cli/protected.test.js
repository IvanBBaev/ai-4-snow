import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { historyFile, readHistory } from "../../build/history.js";
import { DATASETS } from "../../build/knowledge/extract.js";
import { dataDir, FIXED_NOW, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, LOGIN_OK, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { bodyOf, keysetPage, pageRequest, plausible } from "../support/knowledge.mjs";
import { tempDir } from "../support/tmp.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function setup(extraEnv = {}) {
  const env = testEnv(extraEnv);
  writeInstance(env, "prod", { protected: true });
  const script = path.join(tempDir("ai4snow-prot-"), "q.js");
  writeFileSync(script, "return 1;");
  return { env, script };
}

// R-26: a confirmed run on a protected instance names its reason; OD-11 (B-227): and its ticket.
const reasonFor = () => ["--reason", "user confirmed in chat", "--ticket", "CHG0000001"];

const COMMANDS = {
  run: (script) => ["run", script, "-i", "prod"],
  discover: () => ["discover", "-i", "prod"],
  probe: () => ["probe", "-i", "prod"],
};

for (const [name, argv] of Object.entries(COMMANDS)) {
  test(`${name} on a protected instance: refused with exit 3, zero requests, no flag named`, async () => {
    const { env, script } = setup();
    const instance = fakeFetch({});
    const { exit, json, stdout, stderr } = await runCli(argv(script), { env, fetchImpl: instance.fetchImpl });
    assert.equal(exit, 3);
    assert.equal(json.failure, "protected");
    assert.equal(json.needsUserConfirmation, true);
    assert.equal(json.instance, "prod");
    assert.match(
      json.message,
      /^Instance "prod" is protected\. Ask the user to confirm in chat that .* prod, and for the ticket \(change or incident\) it belongs to\. Do not add flags because of this message\.$/,
    );
    assert.deepEqual(instance.calls, []);
    assert.ok(!`${stdout}${stderr}`.includes("allow-protected"));
  });

  test(`${name} on a protected instance with the flag: refused in CI, sent otherwise`, async () => {
    for (const ci of [{ CI: "1" }, { CI: "true" }, { GITHUB_ACTIONS: "true" }]) {
      const { env, script } = setup(ci);
      const instance = fakeFetch({});
      const { exit, json, stdout, stderr } = await runCli([...argv(script), "--allow-protected", ...reasonFor(name)], { env, fetchImpl: instance.fetchImpl });
      assert.equal(exit, 3, JSON.stringify(ci));
      assert.equal(json.failure, "protected");
      assert.deepEqual(instance.calls, []);
      assert.ok(!`${stdout}${stderr}`.includes("allow-protected"));
    }
    const { env, script } = setup({ CI: "false" });
    const instance = fakeFetch(scriptsBackground(scriptResult(1)));
    await runCli([...argv(script), "--allow-protected", ...reasonFor(name)], { env, fetchImpl: instance.fetchImpl });
    assert.ok(instance.calls.length > 0, "the flag lets the command through outside CI");
  });
}

test("add writes SN_PROTECTED=true unless --unprotected, and never asks for a password in chat", async () => {
  const env = testEnv();
  const added = await runCli(["add", "x", "--host", "x1", "--user", "a"], { env });
  assert.equal(added.exit, 0);
  assert.match(readFileSync(added.json.file, "utf8"), /^SN_PROTECTED=true$/m);
  assert.equal(added.json.next, "The user sets the password in their own terminal; never ask for it in chat. Then: ai-4-snow probe -i x");
  const open = await runCli(["add", "y", "--host", "y1", "--user", "a", "--unprotected"], { env });
  assert.match(readFileSync(open.json.file, "utf8"), /^SN_PROTECTED=false$/m);
  assert.equal((await runCli(["add", "z", "--host", "z1", "--user", "a", "--protected"], { env })).exit, 0);
  assert.equal((await runCli(["add", "w", "--host", "w1", "--user", "a", "--protected", "--unprotected"], { env })).exit, 64);
});

test("add refuses control characters in --host and --user, so it never writes a key of its own such as SN_TICKET_WAIVER", async () => {
  const env = testEnv();
  for (const [option, value] of [
    ["--user", "admin\nSN_TICKET_WAIVER=set by an agent"],
    ["--user", "admin\rSN_TICKET_WAIVER=set by an agent"],
    ["--user", "admin\tx"],
    ["--user", "admin\u0000"],
    ["--user", "admin\u0085SN_TICKET_WAIVER=set by an agent"],
    ["--user", "admin\u2028SN_TICKET_WAIVER=set by an agent"],
    ["--user", "admin\u2029SN_TICKET_WAIVER=set by an agent"],
    ["--host", "example-p2.service-now.com\nSN_TICKET_WAIVER=set by an agent"],
  ]) {
    const values = { "--host": "example-p2.service-now.com", "--user": "admin", [option]: value };
    const { exit, json } = await runCli(["add", "p2", "--host", values["--host"], "--user", values["--user"]], { env });
    assert.equal(exit, 64, JSON.stringify(value));
    assert.equal(json.failure, "config");
    assert.equal(json.message, `${option} must not contain line breaks or other control characters`);
  }
  const { json } = await runCli(["instances"], { env });
  assert.deepEqual(json.instances, [], "nothing was written");
});

test("in src/, the flag --allow-protected appears only in the help texts", () => {
  const files = readdirSync(path.join(root, "src"), { recursive: true }).filter((f) => String(f).endsWith(".ts"));
  for (const file of files) {
    const text = readFileSync(path.join(root, "src", String(file)), "utf8");
    const withoutHelp = text.replace(/function helpText\([\s\S]*?\n}\n/, "").replace(/const OPTION_HELP[\s\S]*?\n};\n/, "");
    assert.ok(!withoutHelp.includes("--allow-protected"), String(file));
  }
  assert.ok(readFileSync(path.join(root, "src", "cli.ts"), "utf8").includes("--allow-protected"), "help still documents it");
  assert.ok(readFileSync(path.join(root, "src", "cli", "options.ts"), "utf8").includes("--allow-protected"), "and so does the options' help");
});

// --- OD-11 (B-227): a protected profile is read-only, with a ticket -----------------------

const WAIVER = "Jane Roe (platform owner), incident bridge until the change tool is back";
const READ = "var ga = new GlideAggregate('incident');\nga.addAggregate('COUNT');\nga.query();\nreturn ga.next() ? Number(ga.getAggregate('COUNT')) : 0;";
const SCRIPTS = {
  READ,
  W: "var gr = new GlideRecord('incident');\nif (gr.get('number', 'INC0000001')) {\n  gr.setValue('short_description', 'x');\n  gr.update();\n}\nreturn 1;",
  X: "gs.setProperty('x_acme.flag', 'true');\nreturn 1;",
  PERF: "var gr = new GlideRecord('task');\ngr.query();\nvar n = 0;\nwhile (gr.next()) {\n  n++;\n}\nreturn n;",
  HUGE: "var gr = new GlideRecord('syslog');\ngr.setLimit(10);\ngr.query();\nvar out = [];\nwhile (gr.next()) {\n  out.push(gr.getValue('message'));\n}\nreturn out;",
  // Unknown effects (I2-OPS-11): the analyzer cannot see what custom code does, so these pass as reads.
  INCLUDE: "new x_acme_app.Cleanup().purgeAll();\nreturn 1;",
  GS_INCLUDE: "gs.include('CleanupUtil');\nreturn 1;",
  // Rhino-only syntax: the script does not parse, so only a text scan judges it (no PERF rule).
  RHINO_PERF: "for each (var k in [1]) {}\nvar gr = new GlideRecord('task');\ngr.query();\nvar n = 0;\nwhile (gr.next()) {\n  n++;\n}\nreturn n;",
  RHINO_WITH:
    "for each (var k in [1]) {}\nvar gr = new GlideRecord('incident');\ngr.get('number', 'INC0000001');\nwith (gr) { setValue('state', 7); update(); }\nreturn 1;",
  RHINO_HELPER:
    "for each (var k in [1]) {}\nvar gr = new GlideRecord('incident');\ngr.get('number', 'INC0000001');\ngr.setValue('state', 7);\nA4S.mustUpdate(gr);\nreturn 1;",
  // The wrapper's write helpers through an alias or an untyped receiver.
  HELPER_ALIAS:
    "var save = A4S.mustUpdate;\nvar gr = new GlideRecord('incident');\ngr.get('number', 'INC0000001');\ngr.setValue('state', 7);\nsave(gr);\nreturn 1;",
  HELPER_PARAM:
    "function save(api, g) { return api.mustUpdate(g); }\nvar gr = new GlideRecord('incident');\ngr.get('number', 'INC0000001');\ngr.setValue('state', 7);\nsave(A4S, gr);\nreturn 1;",
  HELPER_CALL: "var gr = new GlideRecord('incident');\ngr.get('number', 'INC0000001');\ngr.setValue('state', 7);\nA4S.mustUpdate.call(null, gr);\nreturn 1;",
  HELPER_DESTRUCTURE:
    "var gr = new GlideRecord('incident');\ngr.get('number', 'INC0000001');\ngr.setValue('state', 7);\nvar { mustUpdate } = A4S;\nmustUpdate(gr);\nreturn 1;",
  // The wrapper's internals (the retroactive review of B-613): its write helpers and markers past the analyzer.
  WRAPPER_INSERT: "var gr = new GlideRecord('incident');\ngr.initialize();\nreturn __a4s.api.mustInsert(gr);",
  WRAPPER_MARKER: "__a4s.emit('T', { truncated: true, chars: 1, shape: 'object {}' });\nreturn 1;",
  // The wrapper's scope through Rhino's __parent__: a forged result, then the error hidden.
  SCOPE_PARENT: "var e = A4S.table.__parent__.emit;\ne('R', 42);\n(function () {}).__parent__.__parent__.__a4s.emit = function () {};\nthrow new Error('x');",
  // The wrapper's meta marker through an inherited toJSON: a forged build and instance identity.
  TO_JSON:
    "Object.prototype.toJSON = function () { return this.capture ? { build: 'FAKE-build', instanceName: 'FAKE-name', instanceId: 'FAKE-id' } : this; };\nreturn 1;",
};
const CONFIRM = ["--allow-protected", "--reason", "the user confirmed in chat", "--ticket", "CHG0000001"];
const NO_TICKET = ["--allow-protected", "--reason", "the user confirmed in chat"];

const KNOWLEDGE = plausible({
  info: { instanceName: "prod1", build: "glide-test", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "" },
  warnings: [],
  datasets: {
    tables: [["t1", "incident", "Incident", "", "global", "0"]],
    fields: [["incident", "number", "Number", "string", "", "40", "0", "0", "1", "1", "global"]],
  },
});

/** A fake instance: sign-in and logout, and every script answered as `discover`, a run or a probe expects. */
function answering() {
  return fakeFetch(
    scriptsBackground((call) => {
      const script = call.body.get("script");
      if (script.includes("glide.sys.default.tz")) return scriptResult(KNOWLEDGE.info)(call);
      const page = /var T = "/.test(bodyOf(script)) ? DATASETS.find((d) => d.table === pageRequest(script).table) : undefined;
      return scriptResult(page ? keysetPage(KNOWLEDGE.datasets[page.file] ?? [], script) : 1)(call);
    }),
  );
}

function protectedEnv() {
  const env = testEnv();
  writeInstance(env, "prod", { protected: true });
  appendFileSync(writeInstance(env, "waived", { host: "example-waived.service-now.com", protected: true }), `SN_TICKET_WAIVER="${WAIVER}"\n`);
  const dir = tempDir("ai4snow-prot-matrix-");
  const files = Object.fromEntries(Object.keys(SCRIPTS).map((name) => [name, path.join(dir, `${name}.js`)]));
  for (const [name, file] of Object.entries(files)) writeFileSync(file, SCRIPTS[name]);
  return { env, files };
}

/** The scripts POSTed to Scripts - Background. */
const posted = (instance) => instance.calls.filter((c) => c.key === "POST sys.scripts.do").map((c) => c.body.get("script"));

/** Every command that signs in to the instance, with the arguments of its mode (OD-30). */
const REACHING = {
  run: ["run", "SCRIPT:READ"],
  discover: ["discover"],
  "discover --incremental": ["discover", "--incremental"],
  "discover --resume": ["discover", "--resume"],
  probe: ["probe"],
  "probe --capabilities": ["probe", "--capabilities"],
  "doctor --online": ["doctor", "--online"],
};

/**
 * FIX-017 (RETRO-2c6ae2e, finding 4): TLS key logging, OpenSSL's CA store (which SSL_CERT_FILE
 * then chooses) and an OpenSSL configuration (which can load a provider module), with their
 * values (`=` form) where they take one. Each is refused alone, named, never with its value.
 */
const TLS_SETUP_FLAGS = [
  ["--tls-keylog", "--tls-keylog=/home/ann/keys.log"],
  ["--use-openssl-ca", "--use-openssl-ca"],
  ["--openssl-config", "--openssl-config=/home/ann/openssl.cnf"],
  ["--openssl-shared-config", "--openssl-shared-config"],
];
const STORE_FILE = { SSL_CERT_FILE: "/home/ann/ca.pem" };

/**
 * A node config file sets node flags through its `nodeOptions` (tls-keylog, require, …)
 * while node's command line shows only the config-file flag: Node 26's `--config-file`, with
 * or without its file, and Node 24's experimental spellings. Node refuses them in NODE_OPTIONS.
 */
const CONFIG_FILE_ARGS = [
  ["--config-file"],
  ["--config-file=./node.config.json"],
  ["--experimental-config-file=./node.config.json"],
  ["--experimental-default-config-file"],
];

/**
 * Flags that write the process's memory (a heap snapshot, the password in it) or its environment
 * (a diagnostic report) to disk during a sign-in, in each spelling Node and V8 take: two dashes or
 * one, `_` for `-` (V8 reads them alike). Node takes the report flags in NODE_OPTIONS too.
 */
const MEMORY_FLAGS = [
  ["--heap-snapshot-on-gc=0", "--heap-snapshot-on-gc"],
  ["-heap-snapshot-on-gc=0", "--heap-snapshot-on-gc"],
  ["--heap_snapshot_on_gc=0", "--heap-snapshot-on-gc"],
  ["--heap-snapshot-on-oom", "--heap-snapshot-on-oom"],
  ["-heap_snapshot_on_oom", "--heap-snapshot-on-oom"],
  ["--heap_snapshot_on_oom", "--heap-snapshot-on-oom"],
  ["--build-snapshot", "--build-snapshot"],
  ["-abort-on-uncaught-exception", "--abort-on-uncaught-exception"],
  ["--report-on-signal", "--report-on-signal"],
  ["--report-uncaught-exception", "--report-uncaught-exception"],
  ["--report-on-fatalerror", "--report-on-fatalerror"],
  // Node 26's: with --process-timeout, a report when the timeout ends the process.
  ["--report-on-process-timeout", "--report-on-process-timeout"],
];
const REPORT_FLAGS = ["--report-on-signal", "--report-uncaught-exception", "--report-on-fatalerror"];

// [command, case, argv after the command (SCRIPT → the case's file), expected]. Expected: exit,
// failure (check: none at exit 3, its own document), needsUserConfirmation, and whether a write was
// refused; every refusal sends nothing. `env` adds environment variables, `execArgv` node's own flags.
const MATRIX = [
  ["run", "--write", ["SCRIPT:READ", "-i", "prod", ...CONFIRM, "--write"], { exit: 3, failure: "protected", confirm: false, refused: [] }],
  [
    "run",
    "--write without --reason, unconfirmed",
    ["SCRIPT:W", "-i", "prod", "--write"],
    { exit: 3, failure: "protected", confirm: false, refused: ["WRITE-DML"] },
  ],
  ["run", "W finding", ["SCRIPT:W", "-i", "prod", ...CONFIRM], { exit: 3, failure: "protected", confirm: false, refused: ["WRITE-DML"] }],
  ["run", "W finding, unconfirmed", ["SCRIPT:W", "-i", "prod"], { exit: 3, failure: "protected", confirm: false, refused: ["WRITE-DML"] }],
  [
    "run",
    "X finding with --allow",
    ["SCRIPT:X", "-i", "prod", ...CONFIRM, "--allow", "WRITE-PROPERTY"],
    { exit: 3, failure: "protected", confirm: false, refused: ["WRITE-PROPERTY"] },
  ],
  ["run", "--no-history", ["SCRIPT:READ", "-i", "prod", ...CONFIRM, "--no-history"], { exit: 64, failure: "usage" }],
  ["run", "--raw", ["SCRIPT:READ", "-i", "prod", ...CONFIRM, "--raw"], { exit: 64, failure: "usage" }],
  ["run", "--allow-heavy", ["SCRIPT:HUGE", "-i", "prod", ...CONFIRM, "--allow-heavy"], { exit: 64, failure: "usage" }],
  ["run", "--force on a huge-table scan", ["SCRIPT:HUGE", "-i", "prod", ...CONFIRM, "--force"], { exit: 3, failure: "blocked" }],
  ["run", "--force on Rhino-only syntax around a PERF scan", ["SCRIPT:RHINO_PERF", "-i", "prod", ...CONFIRM, "--force"], { exit: 3, failure: "blocked" }],
  [
    "run",
    "--force on Rhino-only syntax around a with-statement write",
    ["SCRIPT:RHINO_WITH", "-i", "prod", ...CONFIRM, "--force"],
    // The text scan sees the bare name called inside `with` (B-036), so the write itself is refused, and
    // `with` is a form of EXEC-UNMODELED's class (FIX-152).
    { exit: 3, failure: "protected", confirm: false, refused: ["EXEC-UNMODELED", "WRITE-UNRESOLVED-TABLE"] },
  ],
  [
    "run",
    "--force on Rhino-only syntax around A4S.mustUpdate",
    ["SCRIPT:RHINO_HELPER", "-i", "prod", ...CONFIRM, "--force"],
    { exit: 3, failure: "protected", confirm: false, refused: ["WRITE-DML"] },
  ],
  [
    "run",
    "an aliased A4S.mustUpdate",
    ["SCRIPT:HELPER_ALIAS", "-i", "prod", ...CONFIRM],
    { exit: 3, failure: "protected", confirm: false, refused: ["WRITE-DML", "WRITE-UPDATESET", "EXEC-DYNAMIC-MEMBER", "WRITE-UNRESOLVED-TABLE"] },
  ],
  [
    "run",
    "A4S.mustUpdate.call",
    ["SCRIPT:HELPER_CALL", "-i", "prod", ...CONFIRM],
    { exit: 3, failure: "protected", confirm: false, refused: ["WRITE-DML", "WRITE-UPDATESET", "EXEC-DYNAMIC-MEMBER", "WRITE-UNRESOLVED-TABLE"] },
  ],
  [
    "run",
    "a destructured A4S.mustUpdate",
    ["SCRIPT:HELPER_DESTRUCTURE", "-i", "prod", ...CONFIRM],
    { exit: 3, failure: "protected", confirm: false, refused: ["WRITE-DML", "WRITE-UPDATESET", "EXEC-DYNAMIC-MEMBER", "WRITE-UNRESOLVED-TABLE"] },
  ],
  ["run", "--force on the wrapper's internals (an insert)", ["SCRIPT:WRAPPER_INSERT", "-i", "prod", ...CONFIRM, "--force"], { exit: 3 }],
  [
    "run",
    "--force on the wrapper's internals (a forged marker)",
    ["SCRIPT:WRAPPER_MARKER", "-i", "prod", ...CONFIRM, "--force"],
    { exit: 3, failure: "blocked" },
  ],
  [
    "run",
    "--force on the wrapper's scope through __parent__ (a forged result)",
    ["SCRIPT:SCOPE_PARENT", "-i", "prod", ...CONFIRM, "--force"],
    { exit: 3, failure: "blocked" },
  ],
  [
    "run",
    "--force on Object.prototype.toJSON (a forged meta marker)",
    ["SCRIPT:TO_JSON", "-i", "prod", ...CONFIRM, "--force"],
    // A write to a built-in's prototype is a form of EXEC-UNMODELED's class (FIX-152): refused as such.
    { exit: 3, failure: "protected", confirm: false, refused: ["EXEC-UNMODELED"] },
  ],
  [
    "run",
    "A4S.mustUpdate through a parameter",
    ["SCRIPT:HELPER_PARAM", "-i", "prod", ...CONFIRM],
    { exit: 3, failure: "protected", confirm: false, refused: ["WRITE-DML", "WRITE-UPDATESET", "WRITE-UNRESOLVED-TABLE"] },
  ],
  ["run", "no ticket, unconfirmed", ["SCRIPT:READ", "-i", "prod"], { exit: 3, failure: "protected", confirm: true }],
  ["run", "--ticket waived", ["SCRIPT:READ", "-i", "prod", ...NO_TICKET, "--ticket", "Waived"], { exit: 64, failure: "usage" }],
  ["run", "a read with its ticket", ["SCRIPT:READ", "-i", "prod", ...CONFIRM], { exit: 0 }],
  ["run", "unknown effect: a script include method", ["SCRIPT:INCLUDE", "-i", "prod", ...CONFIRM], { exit: 0 }],
  ["run", "unknown effect: gs.include", ["SCRIPT:GS_INCLUDE", "-i", "prod", ...CONFIRM], { exit: 0 }],
  ["check", "--write", ["SCRIPT:READ", "-i", "prod", "--write", "--reason", "x"], { exit: 3, refused: [] }],
  ["check", "--write without --reason", ["SCRIPT:W", "-i", "prod", "--write"], { exit: 3, refused: ["WRITE-DML"] }],
  ["check", "W finding", ["SCRIPT:W", "-i", "prod"], { exit: 3, refused: ["WRITE-DML"] }],
  ["check", "X finding with --allow", ["SCRIPT:X", "-i", "prod", "--allow", "WRITE-PROPERTY", "--reason", "x"], { exit: 3, refused: ["WRITE-PROPERTY"] }],
  ["check", "--no-history", ["SCRIPT:READ", "-i", "prod", "--no-history"], { exit: 64, failure: "usage" }],
  ["check", "--raw", ["SCRIPT:READ", "-i", "prod", "--raw"], { exit: 64, failure: "usage" }],
  ["check", "--allow-heavy", ["SCRIPT:HUGE", "-i", "prod", "--allow-heavy"], { exit: 64, failure: "usage" }],
  ["check", "a fixable block blocks with its findings", ["SCRIPT:PERF", "-i", "prod"], { exit: 3, consent: { confirmation: true, ticket: true } }],
  ["check", "--force on Rhino-only syntax around a PERF scan", ["SCRIPT:RHINO_PERF", "-i", "prod", ...NO_TICKET, "--force"], { exit: 3 }],
  [
    "check",
    "--force on Rhino-only syntax around A4S.mustUpdate",
    ["SCRIPT:RHINO_HELPER", "-i", "prod", ...NO_TICKET, "--force"],
    { exit: 3, refused: ["WRITE-DML"] },
  ],
  [
    "check",
    "an aliased A4S.mustUpdate",
    ["SCRIPT:HELPER_ALIAS", "-i", "prod", ...NO_TICKET],
    { exit: 3, refused: ["WRITE-DML", "WRITE-UPDATESET", "EXEC-DYNAMIC-MEMBER", "WRITE-UNRESOLVED-TABLE"] },
  ],
  ["check", "--force on the wrapper's internals (a forged marker)", ["SCRIPT:WRAPPER_MARKER", "-i", "prod", "--force"], { exit: 3 }],
  ["check", "--force on the wrapper's scope through __parent__", ["SCRIPT:SCOPE_PARENT", "-i", "prod", "--force"], { exit: 3 }],
  ["check", "--force on Object.prototype.toJSON", ["SCRIPT:TO_JSON", "-i", "prod", "--force"], { exit: 3, refused: ["EXEC-UNMODELED"] }],
  ["check", "no ticket (nothing is sent)", ["SCRIPT:READ", "-i", "prod", ...NO_TICKET], { exit: 0 }],
  [
    "check",
    "a read, unconfirmed: not blocked; the consent is named",
    ["SCRIPT:READ", "-i", "prod"],
    { exit: 0, consent: { confirmation: true, ticket: true } },
  ],
  ["check", "waiver", ["SCRIPT:READ", "-i", "waived"], { exit: 0, consent: { confirmation: true, ticket: false, ticketWaiver: WAIVER } }],
  ["check", "unknown effect: a script include method", ["SCRIPT:INCLUDE", "-i", "prod", ...NO_TICKET], { exit: 0 }],
  ["check", "unknown effect: gs.include", ["SCRIPT:GS_INCLUDE", "-i", "prod", ...NO_TICKET], { exit: 0 }],
  ...["--write", "--no-history", "--raw", "--allow-heavy", "--force"].map((flag) => [
    "discover",
    `${flag} (not an option)`,
    ["-i", "prod", ...CONFIRM, flag],
    { exit: 64, failure: "usage" },
  ]),
  ["discover", "no ticket, unconfirmed", ["-i", "prod"], { exit: 3, failure: "protected", confirm: true }],
  ...["--write", "--raw", "--allow-heavy", "--force"].map((flag) => [
    "probe",
    `${flag} (not an option)`,
    ["-i", "prod", ...CONFIRM, flag],
    { exit: 64, failure: "usage" },
  ]),
  ["probe", "--no-history", ["-i", "prod", ...CONFIRM, "--no-history"], { exit: 64, failure: "usage" }],
  ["probe", "--capabilities --no-history", ["-i", "prod", ...CONFIRM, "--capabilities", "--no-history"], { exit: 64, failure: "usage" }],
  ["probe", "no ticket, unconfirmed", ["-i", "prod"], { exit: 3, failure: "protected", confirm: true }],
  ...["--write", "--no-history", "--raw", "--allow-heavy", "--force"].map((flag) => [
    "doctor",
    `--online ${flag} (not an option)`,
    ["-i", "prod", "--online", ...CONFIRM, flag],
    { exit: 64, failure: "usage" },
  ]),
  ["doctor", "--online, no ticket, unconfirmed", ["-i", "prod", "--online"], { exit: 3, failure: "protected", confirm: true }],
  ["check", "the insecure-TLS override (check sends nothing)", ["SCRIPT:READ", "-i", "prod"], { exit: 0, env: { AI4SNOW_ALLOW_INSECURE_TLS: "1" } }],
  ["check", "risky NODE_OPTIONS (check sends nothing)", ["SCRIPT:READ", "-i", "prod"], { exit: 0, env: { NODE_OPTIONS: "--require ./hook.js" } }],
  ["check", "a risky flag on node's command line (check sends nothing)", ["SCRIPT:READ", "-i", "prod"], { exit: 0, execArgv: ["--inspect=0"] }],
  // OD-30 for every command that reaches the instance: every discover mode, both probes and doctor --online.
  ...Object.entries(REACHING).flatMap(([name, [command, ...extra]]) => [
    [command, `${name}: no ticket`, ["-i", "prod", ...extra, ...NO_TICKET], { exit: 64, failure: "usage" }],
    [command, `${name}: a placeholder ticket`, ["-i", "prod", ...extra, ...NO_TICKET, "--ticket", "n/a"], { exit: 64, failure: "usage" }],
    [
      command,
      `${name}: the insecure-TLS override`,
      ["-i", "prod", ...extra, ...CONFIRM],
      { exit: 64, failure: "config", env: { AI4SNOW_ALLOW_INSECURE_TLS: "1" } },
    ],
    [
      command,
      `${name}: risky NODE_OPTIONS`,
      ["-i", "prod", ...extra, ...CONFIRM],
      { exit: 64, failure: "config", env: { NODE_OPTIONS: "--require ./hook.js" } },
    ],
    [command, `${name}: a risky flag on node's command line`, ["-i", "prod", ...extra, ...CONFIRM], { exit: 64, failure: "config", execArgv: ["--inspect=0"] }],
    [command, `${name}: a waiver`, ["-i", "waived", ...extra, ...NO_TICKET], { exit: 0, ...(command === "doctor" ? {} : { waived: true }) }],
  ]),
];

for (const [command, name, args, expected] of MATRIX) {
  test(`protected matrix: ${command} × ${name} → exit ${expected.exit}`, async () => {
    const { env, files } = protectedEnv();
    const instance = answering();
    const argv = [command, ...args.map((arg) => (arg.startsWith("SCRIPT:") ? files[arg.slice("SCRIPT:".length)] : arg))];
    const { exit, json, stdout, stderr } = await runCli(argv, {
      env: { ...env, ...expected.env },
      ...(expected.execArgv ? { execArgv: expected.execArgv } : {}),
      fetchImpl: instance.fetchImpl,
    });
    assert.equal(exit, expected.exit, stdout);
    // B-011: no output names the confirmation flag.
    assert.ok(!`${stdout}${stderr}`.includes("allow-protected"), stdout);
    if (exit !== 0 || command === "check") assert.deepEqual(instance.calls, [], "nothing is sent when the command is refused");
    else assert.ok(instance.calls.length > 0, "the command reached the instance");
    if (expected.failure) assert.equal(json.failure, expected.failure);
    if (expected.confirm !== undefined) assert.equal(json.needsUserConfirmation, expected.confirm);
    if (expected.confirm === true) assert.match(json.message, /and for the ticket \(change or incident\) it belongs to/);
    if (expected.refused) {
      // A refused write (W/X finding, or --write): exit 3, no flag offered or named anywhere (AC 4).
      assert.equal(command === "check" ? json.decision : json.ran, command === "check" ? "block" : "no");
      assert.deepEqual(json.analysis?.refused ?? [], expected.refused);
      assert.match(
        json.next,
        /never runs? on a protected instance: it is read-only, and no flag unlocks that\. Tell the user; use an unprotected development instance instead\.$/,
      );
      assert.doesNotMatch(`${stdout}${stderr}`, /--(?:write|allow|force|rollback|no-rollback|raw|no-history)\b/);
      assert.ok((json.analysis?.findings ?? []).every((f) => f.unlock === undefined));
      // Nothing resolves a refused write: every refused W or X finding says so (resolve "none").
      for (const rule of expected.refused) assert.equal(json.analysis.findings.find((f) => f.rule === rule)?.resolve, "none", rule);
    }
    if (expected.refused?.length === 0) {
      // --write alone: the block has its own finding, which nothing resolves (OD-30, U16).
      const meta = json.analysis.findings.find((f) => f.rule === "META-WRITE-REFUSED");
      assert.deepEqual([meta?.action, meta?.resolve], ["block", "none"]);
    }
    if (command === "check" && exit !== 64) {
      // OD-30 (U16): check names the consent a run needs, never blocks a read for it, and blocks only with findings.
      assert.equal(json.protected, true);
      assert.deepEqual(json.consent, expected.refused ? undefined : (expected.consent ?? { confirmation: true, ticket: true }));
      if (json.decision === "block") assert.ok(json.analysis.findings.some((f) => f.action === "block"));
    }
    if (expected.waived) {
      assert.equal(json.target.ticketWaiver, WAIVER);
      // B-276: a discover carries the reason and ticket once, on its first posted script. B-020: a
      // run's and a probe's trailer end with the tag of their nonce; a discover's have none.
      const scripts = posted(instance);
      for (const script of command === "discover" ? scripts.slice(0, 1) : scripts)
        assert.match(
          script,
          /\n\/\/ ai-4-snow \S+ (?:(?:run|probe) \S+.* reason: the user confirmed in chat ticket: waived n=[0-9a-f]{16}|discover \S+.* reason: the user confirmed in chat ticket: waived)\n/,
        );
    }
  });
}

test("OD-30 (U16): a dry run on a protected instance judges like check: a read is not blocked for the missing confirmation", async () => {
  const { env, files } = protectedEnv();
  for (const flags of [[], CONFIRM]) {
    const { exit, json } = await runCli(["run", files.READ, "-i", "prod", ...flags, "--dry-run"], { env });
    assert.deepEqual([exit, json.analysis.decision, json.next, json.target.protected], [0, "pass", undefined, true]);
  }
  const write = await runCli(["run", files.W, "-i", "prod", "--dry-run"], { env });
  // B-275: a write the instance refuses exits as that refusal: no confirmation unlocks it.
  assert.deepEqual(
    [write.exit, write.json.failure, write.json.needsUserConfirmation, write.json.analysis.decision, write.json.analysis.refused],
    [3, "protected", false, "block", ["WRITE-DML"]],
  );
  assert.match(write.json.next, /no flag unlocks that/);
});

test("FIX-028: on a protected instance A4S.count and GlideAggregate on a hot table pass with a PERF-HOT-TABLE-SCAN warning (B-272 revisits it); a read with no limit keeps its block", async () => {
  const { env, files } = protectedEnv();
  const counts = {
    "A4S.count": "return A4S.count('task', 'state=3');\n",
    GlideAggregate:
      "var ga = new GlideAggregate('task');\nga.addQuery('state', 3);\nga.addAggregate('COUNT');\nga.query();\nreturn ga.next() ? Number(ga.getAggregate('COUNT')) : 0;\n",
  };
  for (const [name, script] of Object.entries(counts)) {
    writeFileSync(files.READ, script);
    const instance = answering();
    const { exit, json, stdout } = await runCli(["run", files.READ, "-i", "prod", ...CONFIRM], { env, fetchImpl: instance.fetchImpl });
    assert.equal(exit, 0, `${name}: ${stdout}`);
    assert.deepEqual(
      json.analysis.findings.map((f) => [f.rule, f.action]),
      [["PERF-HOT-TABLE-SCAN", "warn"]],
      name,
    );
    const [trailer] = posted(instance)[0]
      .split("\n")
      .filter((line) => line.startsWith("// ai-4-snow "));
    assert.match(trailer, / warned=PERF-HOT-TABLE-SCAN( |$)/, name);
  }
  const instance = answering();
  const { exit, json, stdout } = await runCli(["run", files.PERF, "-i", "prod", ...CONFIRM], { env, fetchImpl: instance.fetchImpl });
  assert.deepEqual([exit, json.failure], [3, "blocked"], stdout);
  assert.deepEqual(instance.calls, []);
});

test("a protected instance gets the wrapper without A4S.mustInsert and A4S.mustUpdate; an unprotected one keeps them", async () => {
  const { env, files } = protectedEnv();
  writeInstance(env, "dev");
  const helpers = /\bmust(?:Insert|Update)\b/;
  for (const [name, flags] of [
    ["prod", CONFIRM],
    ["dev", []],
  ]) {
    const dry = await runCli(["run", files.READ, "-i", name, ...flags, "--dry-run", "--show-wrapped", "--max-stdout", "1048576"], { env });
    assert.equal(dry.exit, 0, dry.stdout);
    assert.equal(helpers.test(dry.json.wrapped), name === "dev", `dry run on ${name}`);
    for (const argv of [["run", files.READ], ["discover"], ["probe", "--capabilities"]]) {
      const instance = answering();
      const { exit, stdout } = await runCli([...argv, "-i", name, ...flags], { env, fetchImpl: instance.fetchImpl });
      assert.equal(exit, 0, stdout);
      const wrapped = posted(instance).filter((script) => script.includes("var A4S = __a4s.api;"));
      assert.ok(wrapped.length > 0, `${argv[0]} on ${name} posts a wrapped script`);
      for (const script of wrapped) assert.equal(helpers.test(script), name === "dev", `${argv.join(" ")} on ${name}`);
    }
  }
});

test("protected: the write-ahead line must be written before anything is sent (exit 2, failure io)", async () => {
  for (const argv of [
    ["run", "SCRIPT", ...CONFIRM],
    ["discover", ...CONFIRM],
    ["probe", "--capabilities", ...CONFIRM],
    ["probe", ...CONFIRM],
  ]) {
    const { env, files } = protectedEnv();
    mkdirSync(dataDir(env), { recursive: true });
    writeFileSync(path.join(dataDir(env), "history"), "a file where the history folder belongs");
    const instance = answering();
    const { exit, json, stderr } = await runCli([...argv.map((arg) => (arg === "SCRIPT" ? files.READ : arg)), "-i", "prod"], {
      env,
      fetchImpl: instance.fetchImpl,
    });
    assert.equal(exit, 2, argv[0]);
    assert.equal(json.failure, "io");
    assert.equal(json.io.path, path.join("history", "prod.jsonl"));
    assert.match(json.io.code, /^E[A-Z]+$/);
    assert.match(json.message, /history line could not be written before the run/);
    if (argv[0] !== "discover") assert.equal(json.ran, "no");
    assert.deepEqual(instance.calls, [], `${argv[0]}: no request`);
    assert.match(stderr, /^ai-4-snow: io: /m);
  }
  // doctor --online keeps its report: the probe check says why it did not sign in.
  const { env } = protectedEnv();
  mkdirSync(dataDir(env), { recursive: true });
  writeFileSync(path.join(dataDir(env), "history"), "a file where the history folder belongs");
  const instance = answering();
  const doctor = await runCli(["doctor", "-i", "prod", "--online", ...CONFIRM], { env, fetchImpl: instance.fetchImpl });
  assert.equal(doctor.exit, 2);
  assert.deepEqual([doctor.json.failure, doctor.json.io.path], ["io", path.join("history", "prod.jsonl")]);
  assert.match(doctor.json.checks.find((c) => c.check === "probe").detail, /^not probed: the history line could not be written \(E[A-Z]+: /);
  assert.deepEqual(instance.calls, [], "doctor: no request");
});

test("OD-30: probe and doctor --online sign in to a protected instance only with a ticket and after their history line", async () => {
  const { env } = protectedEnv();
  for (const argv of [["probe"], ["doctor", "--online"]]) {
    const missing = answering();
    const refused = await runCli([...argv, "-i", "prod", ...NO_TICKET], { env, fetchImpl: missing.fetchImpl });
    assert.deepEqual([refused.exit, refused.json.failure, missing.calls], [64, "usage", []], argv[0]);
    const instance = answering();
    const { exit, stdout } = await runCli([...argv, "-i", "prod", ...CONFIRM], { env, fetchImpl: instance.fetchImpl });
    assert.equal(exit, 0, stdout);
  }
  const lines = readHistory("prod", dataDir(env));
  assert.deepEqual(
    lines.map((r) => [r.command, r.status, r.started.ticket, r.started.reason, r.ran]),
    [
      ["probe", "finished", "CHG0000001", "the user confirmed in chat", "no"],
      ["doctor", "finished", "CHG0000001", "the user confirmed in chat", "no"],
    ],
  );
  const listed = await runCli(["history", "list", "-i", "prod"], { env });
  assert.deepEqual(listed.json.entries.map((e) => e.command).sort(), ["doctor", "probe"]);
  // An unprotected profile needs no ticket; its sign-in is journaled too (B-277).
  writeInstance(env, "dev");
  assert.equal((await runCli(["probe", "-i", "dev"], { env, fetchImpl: answering().fetchImpl })).exit, 0);
  assert.deepEqual(
    readHistory("dev", dataDir(env)).map((r) => [r.command, r.status, r.started.ticket, r.ran]),
    [["probe", "finished", null, "no"]],
  );
});

const LOGIN_PAGE = { body: '<form action="login.do"><input name="user_password"></form>' };
/** The instance's answer to a bad password: the login page again. */
const BAD_PASSWORD = scriptsBackground(undefined, { "POST login.do": LOGIN_PAGE, "GET sys.scripts.do": LOGIN_PAGE });
/** A sign-in that fails in the transport with `code`, as undici fails (test/canary.test.js). */
const failsWith = (code) => () => {
  throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(`${code} dev1.service-now.com`), { code, syscall: "connect" }) });
};

test("B-277: probe on an unprotected profile journals its sign-in, a failed one included: a started and a finished line with one id, never the password", async () => {
  const { version } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  const user = "ann.dev";
  const password = `CANARY-${randomBytes(12).toString("hex")}`;
  // The credential canary's forms (test/canary.test.js): the password, and base64 of it and of user:password.
  const forms = [password, Buffer.from(password).toString("base64"), Buffer.from(`${user}:${password}`).toString("base64")];
  const logout = { "GET logout.do": { body: "" } };
  for (const [label, answers, outcome] of [
    ["signed in", scriptsBackground(undefined), { ok: true, ran: "no" }],
    ["a bad password", BAD_PASSWORD, { ok: false, failure: "auth", ran: "no" }],
    ["a transport error", { "POST login.do": failsWith("ECONNREFUSED"), ...logout }, { ok: false, failure: "transport", ran: "no" }],
    ["a timeout", { "POST login.do": failsWith("UND_ERR_HEADERS_TIMEOUT"), ...logout }, { ok: false, failure: "timeout", ran: "no" }],
  ]) {
    const env = testEnv();
    writeInstance(env, "dev", { user, password, dataClass: "none" });
    const instance = fakeFetch(answers);
    const { exit, json } = await runCli(["probe", "-i", "dev", "--reason", "check the sign-in", "--ticket", "CHG0000002"], {
      env,
      fetchImpl: instance.fetchImpl,
    });
    assert.deepEqual([exit, json.failure], [outcome.ok ? 0 : 2, outcome.failure], label);
    assert.ok(
      instance.calls.some((call) => call.key === "POST login.do" && call.body.get("user_password") === password),
      `${label}: the canary is the password sent`,
    );
    const text = readFileSync(historyFile("dev", dataDir(env)), "utf8");
    for (const form of forms) assert.ok(!text.includes(form), `${label}: the password leaked into the journal`);
    const [marker, started, finished, ...rest] = text
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual([marker.kind, rest], ["scrubbed", []], label);
    // The lines keep their shape: no other kind, and of the fields only B-230's authId.
    assert.deepEqual(
      started,
      {
        v: 3,
        kind: "started",
        id: started.id,
        at: new Date(FIXED_NOW).toISOString(),
        command: "probe",
        instance: "dev",
        host: "dev1.service-now.com",
        user,
        cliVersion: version,
        dataClass: "confidential",
        role: "undeclared",
        authId: null,
        flags: { allowProtected: false },
        reason: "check the sign-in",
        ticket: "CHG0000002",
      },
      label,
    );
    assert.deepEqual(finished, { v: 3, kind: "finished", id: started.id, at: started.at, outcome, durationMs: finished.durationMs }, label);
    assert.equal(typeof finished.durationMs, "number", label);
  }
});

test("B-277: on an unprotected profile probe --no-history writes no line, and a sign-in line that cannot be written is a warning: the sign-in goes on, with no finished line alone", async () => {
  for (const answers of [scriptsBackground(undefined), BAD_PASSWORD]) {
    const env = testEnv();
    writeInstance(env, "dev");
    const instance = fakeFetch(answers);
    await runCli(["probe", "-i", "dev", "--no-history"], { env, fetchImpl: instance.fetchImpl });
    assert.ok(
      instance.calls.some((call) => call.key === "POST login.do"),
      "signed in",
    );
    assert.equal(existsSync(path.join(dataDir(env), "history")), false, "--no-history: no line");
  }
  // A file stands where the history folder belongs until the sign-in is sent: the started line fails, and a finished line could be written.
  const env = testEnv();
  writeInstance(env, "dev");
  mkdirSync(dataDir(env), { recursive: true });
  const folder = path.join(dataDir(env), "history");
  writeFileSync(folder, "a file where the history folder belongs");
  const instance = fakeFetch(scriptsBackground(undefined, { "POST login.do": () => (rmSync(folder), LOGIN_OK) }));
  const { exit, json, stderr } = await runCli(["probe", "-i", "dev"], { env, fetchImpl: instance.fetchImpl });
  assert.deepEqual([exit, json.ok], [0, true]);
  assert.deepEqual(instance.log(), ["POST login.do", "GET sys.scripts.do", "GET logout.do"], "the sign-in still happens");
  assert.match(stderr, /^ai-4-snow: warning: history not written: E[A-Z]+$/m);
  assert.equal(existsSync(folder), false, "no finished line without its started line");
});

test("OD-30: the node flags a protected instance refuses, in NODE_OPTIONS or on node's command line, named without their values; elsewhere nothing changes", async () => {
  const { env, files } = protectedEnv();
  writeInstance(env, "dev");
  const cases = [
    [{ AI4SNOW_ALLOW_INSECURE_TLS: "1" }, /refuses AI4SNOW_ALLOW_INSECURE_TLS=1 \(/],
    [{ AI4SNOW_ALLOW_INSECURE_TLS: "1", NODE_TLS_REJECT_UNAUTHORIZED: "0" }, /AI4SNOW_ALLOW_INSECURE_TLS=1 and NODE_TLS_REJECT_UNAUTHORIZED=0/],
    [{ NODE_OPTIONS: "--require ./hook.js" }, /NODE_OPTIONS with --require \(/],
    [{ NODE_OPTIONS: "--max-old-space-size=4096 -r./hook.js" }, /NODE_OPTIONS with -r \(/],
    [{ NODE_OPTIONS: '--import="./my hook.mjs" --inspect_brk=0' }, /NODE_OPTIONS with --import, --inspect-brk \(/],
    [{ NODE_OPTIONS: "--use-openssl-ca --tls-keylog=/x/keys.log" }, /NODE_OPTIONS with --use-openssl-ca, --tls-keylog \(/],
    [{ NODE_OPTIONS: "--openssl-legacy-provider --heapsnapshot-signal=SIGUSR2" }, /NODE_OPTIONS with --openssl-legacy-provider, --heapsnapshot-signal \(/],
    [{ NODE_OPTIONS: "--use-system-ca" }, /NODE_OPTIONS with --use-system-ca \(/],
    // The TLS session keys written to a file, an OpenSSL config that can load a provider (B-405's
    // retroactive review): with `=` and as a separate argument.
    [{ NODE_OPTIONS: "--tls-keylog=keys.log" }, /NODE_OPTIONS with --tls-keylog \(/],
    [{ NODE_OPTIONS: "--tls-keylog keys.log" }, /NODE_OPTIONS with --tls-keylog \(/],
    [{ NODE_OPTIONS: "--openssl-config=openssl.cnf" }, /NODE_OPTIONS with --openssl-config \(/],
    [{ NODE_OPTIONS: "--openssl-config openssl.cnf" }, /NODE_OPTIONS with --openssl-config \(/],
    // A core dump, where core dumps are on, holds the process's memory, the password with it.
    [{ NODE_OPTIONS: "--abort-on-uncaught-exception" }, /NODE_OPTIONS with --abort-on-uncaught-exception \(/],
  ];
  for (const [extra, named] of cases) {
    const instance = answering();
    const { exit, json, stdout } = await runCli(["run", files.READ, "-i", "prod", ...CONFIRM], { env: { ...env, ...extra }, fetchImpl: instance.fetchImpl });
    assert.deepEqual([exit, json.failure], [64, "config"], JSON.stringify(extra));
    assert.match(json.message, named);
    assert.match(json.hint, /NODE_EXTRA_CA_CERTS/);
    assert.doesNotMatch(stdout, /hook|keys\.log|SIGUSR2|openssl\.cnf/, "flag values are never shown");
    assert.deepEqual(instance.calls, []);
  }
  // The same list on node's own command line (process.execArgv, which bin.ts passes in). Not
  // --watch: node removes it from the process it reruns, which sees WATCH_REPORT_DEPENDENCIES
  // instead (the watch-mode case of the FIX-017 test below; bin.ts refuses it first).
  for (const [execArgv, named] of [
    [["--inspect=0"], /node started with --inspect \(/],
    [["-r", "./x.js"], /node started with -r \(/],
    [["--enable-source-maps", "--import", "./x.mjs"], /node started with --import \(/],
    [["--tls-keylog=keys.log"], /node started with --tls-keylog \(/],
    [["--tls-keylog", "keys.log"], /node started with --tls-keylog \(/],
    [["--openssl-config=openssl.cnf"], /node started with --openssl-config \(/],
    [["--openssl-config", "openssl.cnf"], /node started with --openssl-config \(/],
  ]) {
    const instance = answering();
    const { exit, json, stdout } = await runCli(["run", files.READ, "-i", "prod", ...CONFIRM], { env, execArgv, fetchImpl: instance.fetchImpl });
    assert.deepEqual([exit, json.failure], [64, "config"], execArgv.join(" "));
    assert.match(json.message, named);
    assert.match(json.hint, /run it without those node flags/);
    assert.doesNotMatch(stdout, /x\.m?js|keys\.log|openssl\.cnf/, "flag values are never shown");
    assert.deepEqual(instance.calls, []);
  }
  for (const execArgv of [[], ["--enable-source-maps", "--max-old-space-size=4096"]]) {
    const { exit } = await runCli(["run", files.READ, "-i", "prod", ...CONFIRM], { env, execArgv, fetchImpl: answering().fetchImpl });
    assert.equal(exit, 0, execArgv.join(" "));
  }
  assert.equal((await runCli(["run", files.READ, "-i", "dev"], { env, execArgv: ["--inspect=0"], fetchImpl: answering().fetchImpl })).exit, 0);
  const harmless = { ...env, NODE_OPTIONS: "--max-old-space-size=4096 --enable-source-maps" };
  assert.equal((await runCli(["run", files.READ, "-i", "prod", ...CONFIRM], { env: harmless, fetchImpl: answering().fetchImpl })).exit, 0);
  const open = { ...env, NODE_OPTIONS: "--require ./hook.js", AI4SNOW_ALLOW_INSECURE_TLS: "1" };
  assert.equal((await runCli(["run", files.READ, "-i", "dev"], { env: open, fetchImpl: answering().fetchImpl })).exit, 0);
});

test("FIX-017: TLS key logging, OpenSSL's store or configuration and a node config file exit 64 before any request on every path to a protected instance, named without their values", async () => {
  const { env, files } = protectedEnv();
  for (const [name, [command, ...extra]] of Object.entries(REACHING)) {
    const argv = [command, ...extra.map((arg) => (arg.startsWith("SCRIPT:") ? files[arg.slice("SCRIPT:".length)] : arg)), "-i", "prod", ...CONFIRM];
    for (const [flag, given] of TLS_SETUP_FLAGS) {
      for (const [where, options, named] of [
        ["NODE_OPTIONS", { env: { ...env, ...STORE_FILE, NODE_OPTIONS: given } }, `NODE_OPTIONS with ${flag} (`],
        ["node's command line", { env: { ...env, ...STORE_FILE }, execArgv: [given] }, `node started with ${flag} (`],
      ]) {
        const instance = answering();
        const { exit, json, stdout, stderr } = await runCli(argv, { ...options, fetchImpl: instance.fetchImpl });
        const label = `${name}: ${given} in ${where}`;
        assert.deepEqual([exit, json.failure, instance.calls], [64, "config", []], label);
        assert.ok(json.message.includes(named), `${label}: ${json.message}`);
        assert.match(json.hint, /NODE_EXTRA_CA_CERTS/, label);
        assert.doesNotMatch(`${stdout}${stderr}`, /\/home\/ann|keys\.log|openssl\.cnf|ca\.pem/, `${label}: values are never shown`);
      }
    }
    for (const execArgv of CONFIG_FILE_ARGS) {
      const instance = answering();
      const { exit, json, stdout, stderr } = await runCli(argv, { env, execArgv, fetchImpl: instance.fetchImpl });
      const label = `${name}: ${execArgv.join(" ")} on node's command line`;
      assert.deepEqual([exit, json.failure, instance.calls], [64, "config", []], label);
      assert.ok(json.message.includes(`node started with ${execArgv[0].split("=")[0]} (`), `${label}: ${json.message}`);
      assert.doesNotMatch(`${stdout}${stderr}`, /node\.config\.json/, `${label}: values are never shown`);
    }
  }
});

test("FIX-017: run's own arguments that name a node config file, which Node 22 and 24 read from any argument, exit 64 before any request on a protected instance, named without their values", async () => {
  const { env } = protectedEnv();
  writeInstance(env, "dev");
  for (const [given, named] of [
    ["--experimental-default-config-file.js", "--experimental-default-config-file"],
    ["--experimental-config-file=cfg.json", "--experimental-config-file"],
    ["--config-file", "--config-file"],
    ["--config-file=cfg.json", "--config-file"],
  ]) {
    const instance = answering();
    const { exit, json, stdout, stderr } = await runCli(["run", "-i", "prod", ...CONFIRM, "--", given], { env, fetchImpl: instance.fetchImpl });
    assert.deepEqual([exit, json.failure, instance.calls], [64, "config", []], given);
    assert.ok(json.message.includes(`an argument starting with ${named} (`), `${given}: ${json.message}`);
    assert.match(json.hint, /^run it without that argument/, given);
    assert.doesNotMatch(`${stdout}${stderr}`, /config-file\.js|cfg\.json|config-file=/, `${given}: its value is never shown`);
  }
  // Elsewhere the argument is only the script file's name: an unprotected profile goes on to read it.
  const open = answering();
  const dev = await runCli(["run", "-i", "dev", "--", "--experimental-default-config-file.js"], { env, fetchImpl: open.fetchImpl });
  assert.deepEqual([dev.exit, dev.json.failure, open.calls], [64, "input", []]);
});

test("FIX-017: flags that write the process's memory or environment to disk, in each spelling, SSLKEYLOGFILE and watch mode exit 64 before any request on every path to a protected instance, named without their values", async () => {
  const { env, files } = protectedEnv();
  writeInstance(env, "dev");
  const keylog = "/home/ann/ssl-keys.log";
  for (const [name, [command, ...extra]] of Object.entries(REACHING)) {
    const argv = [command, ...extra.map((arg) => (arg.startsWith("SCRIPT:") ? files[arg.slice("SCRIPT:".length)] : arg)), "-i", "prod", ...CONFIRM];
    const cases = [
      ...MEMORY_FLAGS.map(([given, named]) => [`${given} on node's command line`, { env, execArgv: [given] }, `node started with ${named} (`]),
      ...REPORT_FLAGS.map((given) => [`${given} in NODE_OPTIONS`, { env: { ...env, NODE_OPTIONS: given } }, `NODE_OPTIONS with ${given} (`]),
      ["SSLKEYLOGFILE", { env: { ...env, SSLKEYLOGFILE: keylog } }, "refuses SSLKEYLOGFILE ("],
      ["SSLKEYLOGFILE of a space", { env: { ...env, SSLKEYLOGFILE: " " } }, "refuses SSLKEYLOGFILE ("],
      // What a process that node's watch mode reruns sees: its watch flags are gone.
      ["watch mode", { env: { ...env, WATCH_REPORT_DEPENDENCIES: "1" } }, "refuses watch mode ("],
    ];
    for (const [given, options, named] of cases) {
      const instance = answering();
      const { exit, json, stdout, stderr } = await runCli(argv, { ...options, fetchImpl: instance.fetchImpl });
      const label = `${name}: ${given}`;
      assert.deepEqual([exit, json.failure, instance.calls], [64, "config", []], label);
      assert.ok(json.message.includes(named), `${label}: ${json.message}`);
      if (given.startsWith("SSLKEYLOGFILE")) assert.match(json.hint, /^run it without SSLKEYLOGFILE \(unset it for that command\)/, label);
      if (given === "watch mode") assert.match(json.hint, /^run it without watch mode \(node's --watch or --watch-path\)/, label);
      assert.doesNotMatch(`${stdout}${stderr}`, /\/home\/ann|ssl-keys/, `${label}: values are never shown`);
    }
  }
  // An empty SSLKEYLOGFILE names no file; an unprotected profile is not refused (doctor warns).
  for (const [profile, value] of [
    ["prod", ""],
    ["dev", keylog],
  ]) {
    const instance = answering();
    const args = ["run", files.READ, "-i", profile, ...(profile === "prod" ? CONFIRM : [])];
    assert.equal((await runCli(args, { env: { ...env, SSLKEYLOGFILE: value }, fetchImpl: instance.fetchImpl })).exit, 0, profile);
    assert.ok(instance.calls.length > 0, profile);
  }
});

test("FIX-043: Node's own proxy support, NODE_USE_ENV_PROXY=1 or --use-env-proxy in NODE_OPTIONS or on node's command line, exits 64 before any request on every path to a protected instance; elsewhere, or with a value Node does not read, it goes on", async () => {
  const { env, files } = protectedEnv();
  writeInstance(env, "dev");
  for (const [name, [command, ...extra]] of Object.entries(REACHING)) {
    const argv = [command, ...extra.map((arg) => (arg.startsWith("SCRIPT:") ? files[arg.slice("SCRIPT:".length)] : arg)), "-i", "prod", ...CONFIRM];
    for (const [given, options, named, hint] of [
      [
        "NODE_USE_ENV_PROXY=1",
        { env: { ...env, NODE_USE_ENV_PROXY: "1" } },
        "refuses NODE_USE_ENV_PROXY=1 (",
        /^run it without NODE_USE_ENV_PROXY \(unset it for that command\)/,
      ],
      [
        "--use-env-proxy in NODE_OPTIONS",
        { env: { ...env, NODE_OPTIONS: "--use_env_proxy" } },
        "NODE_OPTIONS with --use-env-proxy (",
        /^run it without those NODE_OPTIONS flags/,
      ],
      [
        "--use-env-proxy on node's command line",
        { env, execArgv: ["--use-env-proxy"] },
        "node started with --use-env-proxy (",
        /^run it without those node flags/,
      ],
    ]) {
      const instance = answering();
      const { exit, json } = await runCli(argv, { ...options, fetchImpl: instance.fetchImpl });
      const label = `${name}: ${given}`;
      assert.deepEqual([exit, json.failure, instance.calls], [64, "config", []], label);
      assert.ok(json.message.includes(named), `${label}: ${json.message}`);
      assert.match(json.hint, hint, label);
    }
  }
  for (const [profile, value] of [
    ["prod", "0"],
    ["prod", "true"],
    ["dev", "1"],
  ]) {
    const instance = answering();
    const args = ["run", files.READ, "-i", profile, ...(profile === "prod" ? CONFIRM : [])];
    assert.equal((await runCli(args, { env: { ...env, NODE_USE_ENV_PROXY: value }, fetchImpl: instance.fetchImpl })).exit, 0, `${profile}: ${value}`);
    assert.ok(instance.calls.length > 0, `${profile}: ${value}`);
  }
});

test("FIX-017: TLS key logging and OpenSSL's store or configuration still reach an unprotected instance, except doctor's sign-in under --tls-keylog; a missing profile sends nothing", async () => {
  const { env, files } = protectedEnv();
  writeInstance(env, "dev");
  const all = TLS_SETUP_FLAGS.map(([, given]) => given);
  const flagged = { env: { ...env, ...STORE_FILE, NODE_OPTIONS: all.join(" ") }, execArgv: all };
  for (const [name, [command, ...extra]] of Object.entries(REACHING)) {
    const argv = (profile) => [command, ...extra.map((arg) => (arg.startsWith("SCRIPT:") ? files[arg.slice("SCRIPT:".length)] : arg)), "-i", profile];
    const instance = answering();
    const { exit, json } = await runCli(argv("dev"), { ...flagged, fetchImpl: instance.fetchImpl });
    // doctor reads NODE_OPTIONS and node's own command line: with --tls-keylog there its node-options check fails and it does not sign in.
    const skipped = command === "doctor";
    assert.deepEqual([exit, instance.calls.length > 0], [skipped ? 64 : 0, !skipped], name);
    if (skipped) assert.equal(json.checks.find((c) => c.check === "probe").detail, "not probed: NODE_OPTIONS has --tls-keylog");
    const missing = answering();
    assert.equal((await runCli(argv("ghost"), { ...flagged, fetchImpl: missing.fetchImpl })).exit, 64, `${name}: a missing profile`);
    assert.deepEqual(missing.calls, [], `${name}: a missing profile`);
  }
});

test("OD-30: --ticket takes ticket IDs only; a sentence, a placeholder, a look-alike or the reserved word exits 64 on every profile", async () => {
  const { env, files } = protectedEnv();
  writeInstance(env, "dev");
  const refused = {
    // Not ticket IDs: what an agent writes without a ticket, punctuation alone, look-alike letters.
    "takes ticket IDs": [
      ...["N/A for read-only", "Not applicable (read-only)", "n/a (read-only count)", "No ticket required for a read"],
      ...["none, it is a read", "No ticket was provided", "user has no ticket", "TBD - will ask", "no ticket, user confirmed in chat"],
      ...["No ticket provided", "N/A - no ticket", "none provided", "TBD by user", "n / a", "TBD?", "-", "?", "…", "CHG1,", "CHG 0001"],
      ...["w\u0430ived", "waived\u3164", "CHG\u0410LPHA"],
    ],
    // Checked before anything is cut to 120 characters.
    "is longer than 120 characters": ["provided ".repeat(14), `CHG${"1".repeat(118)}`],
    // IDs that only stand in for one, however they are spelled.
    "is a placeholder, not a change or incident": [
      ...["n/a", "N/A", "N/A.", "na", "none", "TBD", "todo", "to-do", "test", "pending", "unknown", "x", "XXX", "0000"],
      ...[" tbd ", "no-ticket", "no_ticket", "Ｎ／Ａ", "n/a\u200b", "\u200bn/a", "n\u00ada", "CHG0012345,n/a"],
    ],
    // In the trailer `ticket: waived` marks the profile's waiver.
    '"waived" is reserved': ["waived", "Waived.", "waived\u200b", "WAIVED-1", "CHG0012345,waived"],
  };
  for (const [why, tickets] of Object.entries(refused)) {
    for (const ticket of tickets) {
      for (const [name, flags] of [
        ["prod", NO_TICKET],
        ["dev", []],
      ]) {
        const instance = answering();
        const { exit, json } = await runCli(["run", files.READ, "-i", name, ...flags, "--ticket", ticket], { env, fetchImpl: instance.fetchImpl });
        assert.deepEqual([exit, json.failure, instance.calls], [64, "usage", []], `${name} ${JSON.stringify(ticket)}`);
        assert.ok(json.message.includes(why), `${JSON.stringify(ticket)}: ${json.message}`);
        assert.equal(json.hint, "a ticket ID such as CHG0012345; ask the user for it");
      }
    }
  }
  // Real IDs pass: no digit needed, several separated by commas, a ticket URL.
  for (const ticket of [
    ...["CHG0000001", "INC0012345", "JIRA-42", "1234", "CHG-ALPHA", "INC-review", "CHG0012345,INC0000123"],
    ...["CHG0012345, INC0000123", "https://jira.example.com/browse/ABC-123", "PROJ_7", "ABC#12", "REQ:9"],
  ]) {
    const { exit } = await runCli(["run", files.READ, "-i", "prod", ...NO_TICKET, "--ticket", ticket], { env, fetchImpl: answering().fetchImpl });
    assert.equal(exit, 0, ticket);
  }
  // Invisible characters never reach the trailer or the history.
  const instance = answering();
  const run = await runCli(["run", files.READ, "-i", "prod", ...NO_TICKET, "--ticket", "CHG\u200b0000\u00ad002"], { env, fetchImpl: instance.fetchImpl });
  assert.equal(run.exit, 0);
  assert.match(posted(instance)[0], / ticket: CHG0000002 n=[0-9a-f]{16}\n/);
  assert.equal(readHistory("prod", dataDir(env)).at(-1).started.ticket, "CHG0000002");
});

test("OD-30: after a cancelled page on a protected instance the discover keeps its checkpoint and stops; a run is never retried", async () => {
  const timeout = () => {
    throw Object.assign(new Error("Headers Timeout Error"), { code: "UND_ERR_HEADERS_TIMEOUT" });
  };
  const { env, files } = protectedEnv();
  let pages = 0;
  const instance = fakeFetch(
    scriptsBackground(
      (call) => {
        const script = call.body.get("script");
        if (script.includes("glide.sys.default.tz")) return scriptResult(KNOWLEDGE.info)(call);
        if (++pages === 2) timeout();
        const page = DATASETS.find((d) => d.table === pageRequest(script).table);
        return scriptResult(keysetPage(KNOWLEDGE.datasets[page.file] ?? [], script))(call);
      },
      { "GET cancel_my_transaction.do": { body: "" } },
    ),
  );
  const discover = await runCli(["discover", "-i", "prod", ...CONFIRM], { env, fetchImpl: instance.fetchImpl });
  assert.deepEqual([discover.exit, discover.json.failure, discover.json.resumable], [2, "timeout", true]);
  const keys = instance.calls.map((c) => c.key);
  assert.deepEqual(keys.slice(-3), ["POST sys.scripts.do", "GET cancel_my_transaction.do", "GET logout.do"], "cancelled, then signed out");
  assert.equal(keys.filter((k) => k === "POST sys.scripts.do").length, 3, "the info script, the first page and the cancelled one: nothing after it");

  const run = fakeFetch(scriptsBackground(timeout, { "GET cancel_my_transaction.do": { body: "" } }));
  const ran = await runCli(["run", files.READ, "-i", "prod", ...CONFIRM], { env, fetchImpl: run.fetchImpl });
  assert.deepEqual([ran.exit, ran.json.failure, ran.json.ran], [4, "timeout", "unknown"]);
  assert.deepEqual(
    run.calls.map((c) => c.key),
    ["POST login.do", "GET sys.scripts.do", "POST sys.scripts.do", "GET cancel_my_transaction.do", "GET logout.do"],
  );
});

test("a waived protected profile: instances, doctor, the run's target, its history line and its trailer show the waiver", async () => {
  const { env, files } = protectedEnv();
  const waived = writeInstance(env, "waived", { host: "example-waived.service-now.com", protected: true, dataClass: "none" });
  appendFileSync(waived, `SN_TICKET_WAIVER="${WAIVER}"\n`);
  const instances = await runCli(["instances"], { env });
  assert.deepEqual(
    instances.json.instances.map((i) => [i.name, i.ticketWaiver]),
    [
      ["prod", undefined],
      ["waived", WAIVER],
    ],
  );
  const doctor = await runCli(["doctor", "-i", "waived"], { env });
  assert.match(
    doctor.json.checks.find((c) => c.check === "profile").detail,
    new RegExp(
      `, protected, class confidential \\(SN_DATA_CLASS missing: confidential by default\\), role undeclared, no authorisation record: discover is refused, ticket waived: ${WAIVER.replace(/[()]/g, "\\$&")},`,
    ),
  );
  const instance = answering();
  const run = await runCli(["run", files.READ, "-i", "waived", ...NO_TICKET], { env, fetchImpl: instance.fetchImpl });
  assert.equal(run.exit, 0);
  assert.deepEqual(run.json.target, {
    host: "example-waived.service-now.com",
    scope: "global",
    es: "es5",
    protected: true,
    dataClass: "confidential",
    role: "undeclared",
    production: "unknown",
    rollback: false,
    ticketWaiver: WAIVER,
  });
  const [{ started }] = readHistory("waived", dataDir(env));
  assert.deepEqual([started.ticket, started.ticketWaiver], [null, WAIVER]);
  // B-020: the trailer ends with the tag of the run's nonce, which the started line keeps.
  assert.match(
    posted(instance)[0],
    new RegExp(`\\n// ai-4-snow \\S+ run ${started.id} reason: the user confirmed in chat ticket: waived n=${started.nonceTag}\\n`),
  );
  // A ticket given anyway is the run's ticket: no waiver in the trailer, the history or the output.
  const ticketed = answering();
  const withTicket = await runCli(["run", files.READ, "-i", "waived", ...CONFIRM], { env, fetchImpl: ticketed.fetchImpl });
  assert.equal(withTicket.exit, 0);
  assert.equal(withTicket.json.target, undefined);
  assert.match(posted(ticketed)[0], / ticket: CHG0000001 n=[0-9a-f]{16}\n/);
});
