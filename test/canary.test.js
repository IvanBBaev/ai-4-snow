import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { EXIT } from "../build/errors.js";
import { runCli, testEnv, writeInstance, dataDir } from "./support/cli.mjs";
import { fakeFetch, scriptError, scriptOutput, scriptResult, scriptsBackground } from "./support/fake-fetch.mjs";
import { bodyOf, keysetPage, plausible } from "./support/knowledge.mjs";
import { tempDir } from "./support/tmp.mjs";

// A credential canary (QA-18): the password must reach login.do and nothing else,
// whichever way a command fails. Every file the CLI writes under its home is
// scanned, except the instance files that hold the password by design.
const CANARY = `CANARY-${randomBytes(12).toString("hex")}`;
const USER = "admin";
const FORMS = [CANARY, Buffer.from(CANARY).toString("base64"), Buffer.from(`${USER}:${CANARY}`).toString("base64")];

const LOGIN_PAGE = { body: '<form action="login.do"><input name="user_password"></form>' };
const LOGOUT = { body: "" };
const INFO = { instanceName: "dev1", build: "glide-test", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "", discoveredBy: USER };
const KNOWLEDGE = plausible({ info: INFO, warnings: [], datasets: {} });

function networkError(code) {
  return Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(`${code} dev1.service-now.com`), { code, syscall: "connect" }) });
}
const fails = (code) => () => {
  throw networkError(code);
};

/** A discovery answer: the instance info, then one page per dataset from KNOWLEDGE. */
function discoveryAnswer({ info = INFO, malformed } = {}) {
  return (call) => {
    const script = call.body.get("script");
    if (script.includes("glide.sys.default.tz")) return scriptResult(info)(call);
    const table = /var T = "([^"]+)"/.exec(bodyOf(script))[1];
    if (table === malformed) return scriptResult({ rows: "nope" })(call);
    const file = { sys_db_object: "tables", sys_dictionary: "fields" }[table];
    return scriptResult(keysetPage(KNOWLEDGE.datasets[file] ?? [], script))(call);
  };
}

const run = (...extra) => ["run", "SCRIPT", "-i", "dev", ...extra];

/** Each failure path: arguments, the fake instance, the expected exit, optional setup. */
const CASES = [
  { name: "run: login.do answers 401", argv: run(), answers: { "POST login.do": { status: 401, body: "" }, "GET logout.do": LOGOUT }, exit: EXIT.notRun },
  {
    name: "run: the login is not accepted",
    argv: run(),
    answers: { "POST login.do": LOGIN_PAGE, "GET sys.scripts.do": LOGIN_PAGE, "GET logout.do": LOGOUT },
    exit: EXIT.notRun,
  },
  {
    name: "run: the form fails to render",
    argv: run(),
    answers: scriptsBackground(undefined, { "GET sys.scripts.do": { status: 500, body: "error" } }),
    exit: EXIT.notRun,
  },
  { name: "run: the CSRF token is rejected", argv: run(), answers: scriptsBackground({ body: "not authorized" }), exit: EXIT.notRun },
  { name: "run: signed out before the POST", argv: run(), answers: scriptsBackground(LOGIN_PAGE), exit: EXIT.notRun },
  { name: "run: connection refused at login", argv: run(), answers: { "POST login.do": fails("ECONNREFUSED"), "GET logout.do": LOGOUT }, exit: EXIT.notRun },
  {
    name: "run: header timeout at login",
    argv: run(),
    answers: { "POST login.do": fails("UND_ERR_HEADERS_TIMEOUT"), "GET logout.do": LOGOUT },
    exit: EXIT.notRun,
  },
  { name: "run: the script threw", argv: run(), answers: scriptsBackground(scriptError({ message: "boom", line: 1, stack: "script:1" })), exit: EXIT.script },
  {
    name: "run: compilation error, proven by the wrapper",
    argv: run(),
    answers: scriptsBackground(
      scriptOutput((m) => [`${m.precondition}{"kind":"compile","detail":{"message":"missing ; before statement","line":1}}`, `${m.meta}{"capture":{}}`]),
    ),
    exit: EXIT.script,
  },
  {
    name: "run: compilation error of the page, unproven",
    argv: run(),
    answers: scriptsBackground(() => ({
      body: "Script completed in scope global: script<PRE>Script compilation error: missing ; before statement (line 1)<BR/></PRE>",
    })),
    exit: EXIT.unknown,
  },
  { name: "run: no result after the POST", argv: run(), answers: scriptsBackground({ status: 502, body: "<html>Bad gateway</html>" }), exit: EXIT.unknown },
  { name: "run: connection reset during the POST", argv: run(), answers: scriptsBackground(fails("ECONNRESET")), exit: EXIT.unknown },
  {
    name: "run: --timeout expires during the POST",
    argv: run("--timeout", "1"),
    answers: scriptsBackground((call) => new Promise((_, reject) => call.signal.addEventListener("abort", () => reject(call.signal.reason)))),
    exit: EXIT.unknown,
  },
  {
    name: "run: extra and forged markers",
    argv: run(),
    answers: scriptsBackground(scriptOutput((m) => [`${m.result}1`, `${m.result}{bad`, `${m.meta}{"capture":{}}`])),
    exit: EXIT.script,
  },
  {
    name: "run: the history cannot be written",
    argv: run(),
    answers: scriptsBackground(scriptResult(1)),
    setup: (env) => writeFileSync((mkdirSync(dataDir(env), { recursive: true }), path.join(dataDir(env), "history")), "a file"),
    exit: EXIT.ok,
  },
  {
    name: "run: the password in --reason and --ticket reaches neither a trailer nor the journal",
    argv: run("--reason", `password=${CANARY}`, "--ticket", "AKIAIOSFODNN7EXAMPLE"),
    answers: scriptsBackground(scriptResult(1)),
    exit: EXIT.ok,
  },
  {
    name: "discover: the password in --reason reaches no page trailer and not the journal",
    argv: ["discover", "-i", "dev", "--reason", `password=${CANARY}`],
    answers: scriptsBackground(discoveryAnswer()),
    exit: EXIT.ok,
  },
  { name: "run: protected instance", argv: run(), profile: { protected: true }, answers: {}, exit: EXIT.notSent },
  {
    name: "run: protected instance from CI",
    argv: run("--allow-protected", "--reason", "user confirmed", "--ticket", "CHG0000001"),
    profile: { protected: true },
    env: { CI: "true" },
    answers: {},
    exit: EXIT.notSent,
  },
  { name: "run: --timeout out of range", argv: run("--timeout", "0"), answers: {}, exit: EXIT.usage },
  { name: "run: malformed SN_PROTECTED", argv: run(), profile: { protected: "maybe" }, answers: {}, exit: EXIT.usage },
  { name: "run: invalid host", argv: run(), profile: { host: "https://exa mple.com" }, answers: {}, exit: EXIT.usage },
  {
    name: "probe: the login is not accepted",
    argv: ["probe", "-i", "dev"],
    answers: { "POST login.do": LOGIN_PAGE, "GET sys.scripts.do": LOGIN_PAGE, "GET logout.do": LOGOUT },
    exit: EXIT.notRun,
  },
  { name: "probe: DNS failure", argv: ["probe", "-i", "dev"], answers: { "POST login.do": fails("ENOTFOUND"), "GET logout.do": LOGOUT }, exit: EXIT.notRun },
  {
    name: "discover: login.do answers 403",
    argv: ["discover", "-i", "dev"],
    answers: { "POST login.do": { status: 403, body: "" }, "GET logout.do": LOGOUT },
    exit: EXIT.notRun,
  },
  {
    name: "discover: malformed instance info",
    argv: ["discover", "-i", "dev"],
    answers: scriptsBackground(discoveryAnswer({ info: { build: "" } })),
    exit: EXIT.notRun,
  },
  {
    name: "discover: malformed page",
    argv: ["discover", "-i", "dev"],
    answers: scriptsBackground(discoveryAnswer({ malformed: "sys_dictionary" })),
    exit: EXIT.notRun,
  },
  {
    name: "discover: the knowledge folder cannot be written",
    argv: ["discover", "-i", "dev"],
    answers: scriptsBackground(discoveryAnswer()),
    setup: (env) => writeFileSync((mkdirSync(dataDir(env), { recursive: true }), path.join(dataDir(env), "knowledge")), "a file"),
    exit: EXIT.internal,
  },
  // B-251: an agent may run check without a prompt; it must never read a profile back.
  { name: "check: the profile file", argv: ["check", "PROFILE"], answers: {}, exit: EXIT.usage },
  { name: "check: the profile with -i", argv: ["check", "PROFILE", "-i", "dev"], answers: {}, exit: EXIT.usage },
  { name: "run: the profile as --file", argv: run("--file", "data=PROFILE"), answers: {}, exit: EXIT.usage },
  { name: "run --dry-run: the profile as the script", argv: ["run", "PROFILE", "-i", "dev", "--dry-run"], answers: {}, exit: EXIT.usage },
  // A copy under a plain name passes the guard; the password line is a syntax error. Outside
  // .ai4snow/ its finding comes without the line (OD-37); inside, the line is shown masked.
  { name: "check: a copy of the profile", argv: ["check", "COPY"], profile: { password: `${CANARY} !` }, answers: {}, exit: EXIT.notSent },
  {
    name: "check: a copy of the profile in .ai4snow/",
    argv: ["check", ".ai4snow/notes.txt"],
    profile: { password: `${CANARY} !` },
    answers: {},
    exit: EXIT.notSent,
  },
];

/** Every file under `dir`, except the instance files. */
function writtenFiles(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath ?? entry.path, entry.name))
    .filter((file) => path.relative(dir, file).split(path.sep)[0] !== "instances");
}

function assertNoCanary(where, text) {
  for (const form of FORMS) assert.equal(text.includes(form), false, `the password leaked into ${where}`);
}

function assertNoPasswordKey(where, value) {
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    assert.doesNotMatch(key, /pass(word)?|pwd|secret/i, `${where} carries a "${key}" key`);
    assertNoPasswordKey(where, child);
  }
}

async function check({ argv, answers, exit, profile = {}, env: extraEnv = {}, setup, script: text = "return 1;", data = {} }) {
  const env = testEnv(extraEnv);
  writeInstance(env, "dev", { user: USER, password: CANARY, ...profile });
  setup?.(env);
  const script = path.join(tempDir("ai4snow-canary-"), "q.js");
  writeFileSync(script, text);
  const work = path.dirname(script);
  const files = { SCRIPT: script, PROFILE: path.join(env.AI4SNOW_HOME, "instances", "dev.env"), COPY: path.join(work, "notes.txt") };
  copyFileSync(files.PROFILE, files.COPY);
  mkdirSync(path.join(work, ".ai4snow"));
  copyFileSync(files.PROFILE, path.join(work, ".ai4snow", "notes.txt"));
  // Data files for --file, in the working folder: their placeholders name them in argv.
  for (const [name, content] of Object.entries(data)) writeFileSync((files[name] = path.join(work, `${name.toLowerCase()}.txt`)), content);
  const placeholder = new RegExp(`\\b(${Object.keys(files).join("|")})\\b`);
  const instance = fakeFetch(answers);
  const result = await runCli(
    argv.map((arg) => arg.replace(placeholder, (name) => files[name])),
    { env, fetchImpl: instance.fetchImpl, cwd: () => work },
  );
  assert.equal(result.exit, exit, `exit ${result.exit}: ${result.stdout}`);
  assertNoCanary("stdout", result.stdout);
  assertNoCanary("stderr", result.stderr);
  for (const call of instance.calls) {
    if (call.key === "POST login.do") continue;
    assertNoCanary(`the ${call.key} request`, `${call.body ?? ""} ${call.cookie ?? ""}`);
  }
  for (const file of writtenFiles(env.AI4SNOW_HOME)) {
    const text = readFileSync(file, "utf8");
    assertNoCanary(path.relative(env.AI4SNOW_HOME, file), text);
    if (file.endsWith(".jsonl")) for (const line of text.trim().split("\n")) assertNoPasswordKey(file, JSON.parse(line));
  }
  return { ...result, instance };
}

test("the canary covers at least 10 failure paths across every exit code", () => {
  assert.ok(CASES.length >= 10);
  assert.deepEqual(
    [...new Set(CASES.map((c) => c.exit))].sort((a, b) => a - b),
    Object.values(EXIT).sort((a, b) => a - b),
  );
});

for (const each of CASES) {
  test(`credential canary: ${each.name}`, async () => {
    await check(each);
  });
}

test("credential canary: a successful run and discover leave the password only in login.do", async () => {
  const ran = await check({ argv: run(), answers: scriptsBackground(scriptResult({ user: USER })), exit: EXIT.ok });
  assert.equal(ran.json.ok, true);
  const discovered = await check({ argv: ["discover", "-i", "dev"], answers: scriptsBackground(discoveryAnswer()), exit: EXIT.ok });
  assert.ok(
    discovered.instance.calls.some((call) => call.key === "POST login.do" && call.body.get("user_password") === CANARY),
    "the canary is the password sent",
  );
});

// B-275: a dry run's stdout never holds the password, as its document or as the summary of one above the stdout budget:
// not through the wrapped script, whose trailer carries --reason, nor through a --file. A --file that holds it is shown
// only where the user asked for the posted text (--show-wrapped), and never in a summary: the spill file goes to the
// home, scanned like every file there, or with --out to the working folder.
const DATA = "a,b\n1,2\n";
const PLANTED = `token=${CANARY}\n`;
const DRY_RUNS = [
  {
    name: "the wrapped script and a --file in its document",
    // The wrapper is above the default budget since it carries the policy's parser (B-966): this one keeps the document on stdout.
    argv: run("--dry-run", "--show-wrapped", "--max-stdout", "1048576", "--file", "data=DATA", "--reason", `password=${CANARY}`),
    data: { DATA },
    exit: EXIT.ok,
    then: ({ json }) => assert.ok(json.wrapped.includes(JSON.stringify(DATA).slice(1, -1)) && json.wrapped.includes(" reason: "), json.wrapped),
  },
  {
    name: "the document of a blocked script",
    // A write's wrapper carries the never list's copy (B-034): this budget keeps its document on stdout.
    argv: run("--dry-run", "--show-wrapped", "--max-stdout", "1048576", "--file", "data=DATA", "--reason", `password=${CANARY}`),
    script: "var gr = new GlideRecord('incident');\nif (gr.get('number', 'INC1')) gr.update();\nreturn 1;",
    data: { DATA },
    exit: EXIT.notSent,
    then: ({ json }) => assert.deepEqual([json.failure, json.dryRun, typeof json.wrapped], ["blocked", true, "string"]),
  },
  {
    name: "a ~930 KB --file: the summary on stdout, the document in the spill file",
    argv: run("--dry-run", "--show-wrapped", "--file", "big=BIG", "--reason", `password=${CANARY}`),
    data: { BIG: `${"y".repeat(1023)}\n`.repeat(930) },
    exit: EXIT.ok,
    then: ({ json }) => {
      assert.deepEqual([json.truncated, json.wrapped], [true, undefined]);
      assert.ok(readFileSync(json.out, "utf8").includes("y".repeat(1023)), "the spill file holds the wrapped script with the --file");
    },
  },
  {
    name: "a --file that holds the password, not shown",
    argv: run("--dry-run", "--file", "data=PLANTED"),
    data: { PLANTED },
    exit: EXIT.ok,
    then: ({ json }) => assert.equal(json.wrapped, undefined),
  },
  {
    name: "a --file that holds the password, shown into --out: the summary holds none of it",
    argv: run("--dry-run", "--show-wrapped", "--file", "data=PLANTED", "--out", "dry.json"),
    data: { PLANTED },
    exit: EXIT.ok,
    then: ({ json }) => {
      assert.deepEqual([json.truncated, json.wrapped], [true, undefined]);
      assert.ok(readFileSync(json.out, "utf8").includes(CANARY), "the --out file holds the posted text the user asked to see");
    },
  },
];

for (const { then, ...each } of DRY_RUNS) {
  test(`credential canary: run --dry-run, ${each.name}`, async () => {
    then(await check(each));
  });
}

// FIX-014 (RETRO-2c6ae2e finding 1): a password or a token written into SN_INSTANCE is never
// printed, whichever command reads the profile; every message still names SN_INSTANCE.
const URL_USER = `PLANTED-${randomBytes(6).toString("hex")}`;
const PLANTED_HOSTS = [
  `https://${URL_USER}:${CANARY}@example.service-now.com`,
  `http://${URL_USER}:${CANARY}@example.service-now.com`,
  `${URL_USER}:${CANARY}@example.service-now.com`,
  `https://${URL_USER}:${CANARY}/x@example.service-now.com`,
  `https://${URL_USER}:${CANARY}@example.service-now.com:8443/nav?x=1`,
  `https://example.service-now.com/?token=${CANARY}`,
  `https://example.service-now.com#${CANARY}`,
  `https://exa mple.com?token=${CANARY}`,
  `https://${URL_USER}:${CANARY}`,
  `${URL_USER}:${CANARY}`,
  `https://${URL_USER}:${CANARY}%40x.acme.service-now.com`,
  `https://${URL_USER}:${CANARY}\uFF20x.acme.service-now.com`,
  `https://example.service-now.com/oauth/${CANARY}`,
  `${CANARY}!${URL_USER}`,
  `${URL_USER}/${CANARY}`,
  `${URL_USER}?${CANARY}`,
];
const PLANTED_COMMANDS = [
  { argv: () => run(), exit: EXIT.usage },
  { argv: () => ["probe", "-i", "dev"], exit: EXIT.usage },
  { argv: () => ["discover", "-i", "dev"], exit: EXIT.usage },
  { argv: () => ["doctor", "-i", "dev"], exit: EXIT.usage },
  { argv: () => ["instances"], exit: EXIT.ok },
  { argv: (host) => ["add", "leak", "--host", host, "--user", "admin"], exit: EXIT.usage, names: /--host/ },
];

for (const { argv: argvOf, exit, names = /SN_INSTANCE/ } of PLANTED_COMMANDS) {
  const argv = argvOf("HOST");
  test(`credential canary: ${argv[0]} never prints a password or user name planted in ${argv[0] === "add" ? "--host" : "SN_INSTANCE"}`, async () => {
    for (const host of PLANTED_HOSTS) {
      const result = await check({ argv: argvOf(host), answers: {}, exit, profile: argv[0] === "add" ? {} : { host } });
      // The URL parser lower-cases a host, so a leak through a shown host is found only in lower case.
      const output = (result.stdout + result.stderr).toLowerCase();
      assert.equal(output.includes(URL_USER.toLowerCase()), false, `the planted user name leaked for ${host}`);
      assert.equal(output.includes(CANARY.toLowerCase()), false, `the planted password leaked for ${host}`);
      assert.equal(result.instance.calls.length, 0, `no request for ${host}`);
      if (argv[0] === "instances") {
        const [entry] = result.json.instances;
        assert.equal(entry.host, "", host);
        assert.equal(entry.ready, false, host);
        assert.equal(entry.protected, true, "a profile with a problem counts as protected");
        assert.match(entry.problem, /^SN_INSTANCE\b/, host);
      } else {
        assert.match(result.stdout + result.stderr, names, `${argv[0]} names the source for ${host}`);
      }
    }
  });
}
