import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { RETIRED_DENY_LIST, WITHHELD_EXCERPT, scanFixtureTree, scanText } from "./support/fixture-guard.mjs";
import { FIXTURES_ROOT, loadScenario, replayFetch } from "./support/replay.mjs";
import { tempDir } from "./support/tmp.mjs";
import { runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { main as sanitizeMain, PLACEHOLDER, sanitizeScenario } from "../scripts/sanitize-fixture.mjs";
import { createMatcher, hashList } from "../scripts/identifier-gate.mjs";

function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function rulesByFile(findings) {
  const byFile = {};
  for (const { file, rule } of findings) (byFile[file] ??= new Set()).add(rule);
  return byFile;
}

const ok = (body, headers = {}) => ({ status: 200, headers: { "content-type": "text/html", ...headers }, body });
// Planted hosts are assembled at run time, so this file passes the identifier gate itself.
const host = (name) => [name, "service-now", "com"].join(".");
const escaped = (name, slashes = 1) => [name, "service-now", "com"].join(`${"\\".repeat(slashes)}.`);

test("committed fixtures pass the guard", () => {
  assert.deepEqual(scanFixtureTree(FIXTURES_ROOT), []);
});

test("the guard fails on planted bad fixtures (test of the test)", () => {
  const root = tempDir("ai4snow-guard-");
  // The identifier gate's hashed list and matcher (B-504), from a temporary list.
  const matcher = createMatcher(hashList("# local only\nAcme Widgets Corp\n").list);
  const get = (pathname, response) => ({ request: { method: "GET", path: pathname }, response });
  writeJson(
    path.join(root, "bad/host.json"),
    get("/welcome.do", { status: 302, headers: { location: "https://dev00000.service-now.com/welcome.do" }, body: "" }),
  );
  writeJson(path.join(root, "bad/url-host.json"), get("/x.do", ok('<a href="https://intranet.acme.org/wiki">wiki</a>')));
  writeJson(
    path.join(root, "bad/jsessionid.json"),
    get("/x.do", { status: 302, headers: { "set-cookie": ["JSESSIONID=8F3A1C0D9E7B6A5F4E3D2C1B0A998877; Path=/"] }, body: "" }),
  );
  writeJson(
    path.join(root, "bad/glide-session-store.json"),
    get("/x.do", ok("", { "set-cookie": "glide_session_store=0A1B2C3D4E5F60718293A4B5C6D7E8F9; Path=/" })),
  );
  writeJson(
    path.join(root, "bad/sysparm-ck-html.json"),
    get("/sys.scripts.do", ok('<input type="hidden" name="sysparm_ck" value="c3f1e2d4a5b6978812ab34cd56ef7890">')),
  );
  writeJson(path.join(root, "bad/sysparm-ck-form.json"), {
    request: { method: "POST", path: "/sys.scripts.do", form: { sysparm_ck: "c3f1e2d4a5b6" } },
    response: ok(""),
  });
  writeJson(path.join(root, "bad/g-ck.json"), get("/sys.scripts.do", ok("<script>var g_ck = 'c3f1e2d4a5b6';</script>")));
  writeJson(path.join(root, "bad/email.json"), get("/x.do", ok("Contact jane.doe@acme.org")));
  writeJson(path.join(root, "bad/password.json"), {
    request: { method: "POST", path: "/login.do", form: { user_name: "fixture.user", user_password: "hunter2" } },
    response: ok(""),
  });
  writeJson(path.join(root, "bad/deny-list.json"), get("/x.do", ok("Welcome to ACME WIDGETS CORP")));
  writeJson(path.join(root, "bad/deny-list-variant.json"), get("/x.do", ok("<b>Acme&nbsp;Widgets_corp</b>")));
  writeJson(path.join(root, "bad/next-to-entry.json"), get("/x.do", ok('Acme Widgets Corp <a href="https://acme.org/">wiki</a>')));
  writeFileSync(path.join(root, "bad/notes.md"), "Recorded from dev00000.service-now.com\n");
  writeFileSync(path.join(root, "bad/host-regex.js"), `const pattern = /^${escaped("qqprod")}$/;\n`);
  writeFileSync(path.join(root, "bad/host-string.js"), `const pattern = new RegExp("${escaped("qqprod", 2)}");\n`);
  writeJson(path.join(root, "bad/host-pattern.json"), { pattern: escaped("qqprod") });
  writeJson(
    path.join(root, "good/clean.json"),
    get("/sys.scripts.do", ok(`<input name="sysparm_ck" value="${PLACEHOLDER.csrfToken}"> ${PLACEHOLDER.email} https://${PLACEHOLDER.host}/`)),
  );
  writeFileSync(path.join(root, "good/escaped.js"), `/^${escaped("example")}$/;\nnew RegExp("${escaped("example", 2)}");\n`);

  const findings = scanFixtureTree(root, { matcher });
  const byFile = rulesByFile(findings);
  const expected = {
    "bad/host.json": "instance host",
    "bad/url-host.json": "host",
    "bad/jsessionid.json": "cookie JSESSIONID",
    "bad/glide-session-store.json": "cookie glide_session_store",
    "bad/sysparm-ck-html.json": "csrf token",
    "bad/sysparm-ck-form.json": "csrf token",
    "bad/g-ck.json": "csrf token",
    "bad/email.json": "email",
    "bad/password.json": "password",
    "bad/deny-list.json": "deny-list",
    "bad/deny-list-variant.json": "deny-list",
    "bad/next-to-entry.json": "host",
    "bad/notes.md": "instance host",
    "bad/host-regex.js": "instance host",
    "bad/host-string.js": "instance host",
    "bad/host-pattern.json": "instance host",
  };
  for (const [file, rule] of Object.entries(expected))
    assert.ok(byFile[file]?.has(rule), `${file} trips "${rule}" (got ${[...(byFile[file] ?? [])].join(", ") || "nothing"})`);
  assert.equal(byFile["good/clean.json"], undefined, "placeholders pass");
  assert.equal(byFile["good/escaped.js"], undefined, "the placeholder host passes with escaped dots too");
  // A finding names the entry number; an excerpt next to an entry is withheld.
  const entryFindings = findings.filter((f) => f.rule === "deny-list");
  assert.deepEqual([...new Set(entryFindings.map((f) => f.file))].sort(), ["bad/deny-list-variant.json", "bad/deny-list.json", "bad/next-to-entry.json"]);
  assert.ok(entryFindings.every((f) => f.excerpt === "(entry 1)"));
  const nearEntry = findings.filter((f) => f.file === "bad/next-to-entry.json" && f.rule === "host");
  assert.ok(nearEntry.length > 0 && nearEntry.every((f) => f.excerpt === WITHHELD_EXCERPT), JSON.stringify(nearEntry));
  for (const finding of findings) assert.ok(!/widgets|dgets corp/i.test(finding.excerpt), `${finding.file}: ${finding.rule} shows (part of) the entry`);
  assert.deepEqual(
    scanFixtureTree(root, { matcher: null }).filter((f) => f.rule === "deny-list"),
    [],
    "without a list the guard checks no entry",
  );
});

test("a text that holds a deny-list entry shows no excerpt, whatever the entry's raw form (B-504)", () => {
  const matcher = createMatcher(hashList("Halvenor Trestle").list);
  const forms = [`Halvenor\n${" ".repeat(40)}Trestle`, `Halvenor\\n${" ".repeat(40)}Trestle`, "Halvenor&nbsp;Trestle", "Halvenor\\u0020Trestle"];
  forms.forEach((form, i) => {
    const findings = scanText(`<p>Hosted on ${host("qqcust")} by ${form} Ltd</p>`, { matcher });
    assert.deepEqual(findings.map((f) => f.rule).sort(), ["deny-list", "instance host"], `form ${i}`);
    assert.ok(
      findings.every((f) => !/halvenor|trestle/i.test(f.excerpt)),
      `form ${i} shows the entry`,
    );
  });
  // A JSON fixture: the structural findings' JSON paths are withheld as well.
  const root = tempDir("ai4snow-guard-");
  writeJson(path.join(root, "x.json"), {
    request: { method: "POST", path: "/x.do", form: { halvenor_trestle: { password: "hunter2" } } },
    response: ok(`by Halvenor\n${" ".repeat(40)}Trestle on ${host("qqcust")}`),
  });
  const findings = scanFixtureTree(root, { matcher });
  assert.ok(findings.some((f) => f.rule === "password") && findings.some((f) => f.rule === "instance host"));
  for (const finding of findings) assert.ok(!/halvenor|trestle/i.test(finding.excerpt), `${finding.rule} shows the entry`);
  assert.match(scanText(`Hosted on ${host("qqcust")}`, { matcher })[0].excerpt, /^Hosted on /, "a text without an entry keeps its excerpts");
});

test("the guard prints file names as the identifier gate prints paths: a segment with an entry or a host is withheld (B-504)", () => {
  const root = tempDir("ai4snow-guard-");
  const matcher = createMatcher(hashList("Halvenor Trestle").list);
  const email = { request: { method: "GET", path: "/x.do" }, response: ok("Contact jane.doe@acme.org") };
  writeJson(path.join(root, "x_halvenor_trestle/01-form.json"), email);
  writeJson(path.join(root, `bad/${host("qqcust")}.json`), email);
  const findings = scanFixtureTree(root, { matcher });
  assert.deepEqual([...new Set(findings.map((f) => `${f.file} ${f.rule}`))].sort(), ["<withheld>/01-form.json email", "bad/<withheld> email"]);
  assert.ok(!/halvenor|trestle|qqcust/i.test(JSON.stringify(findings)));
});

test("the retired plain deny-list is reported and never read (B-504)", () => {
  const root = tempDir("ai4snow-guard-");
  writeFileSync(path.join(root, RETIRED_DENY_LIST), "# local only\nhttps://intranet.acme.org\n");
  assert.deepEqual(
    scanFixtureTree(root, { matcher: null }).map(({ file, rule }) => [file, rule]),
    [[RETIRED_DENY_LIST, "retired deny-list"]],
  );
});

test("the guard fails on an oversized fixture", () => {
  const root = tempDir("ai4snow-guard-");
  writeFileSync(path.join(root, "big.json"), JSON.stringify({ body: "x".repeat(2 * 1024 * 1024) }));
  assert.deepEqual(
    scanFixtureTree(root).map((f) => f.rule),
    ["size"],
  );
});

// A synthetic "raw" recording: what a capture of a real session would hold before sanitizing.
const RAW_HOST = "dev00000.service-now.com";
const RAW_USER_SYS_ID = "6816f79cc0a8016401c5a33be04be441";
const RAW = {
  "01-login.json": {
    request: {
      method: "POST",
      path: "/login.do",
      form: { user_name: "jane.doe", user_password: "S3cret!pass", sys_action: "sysverb_login", sysparm_login_url: "welcome.do" },
    },
    response: {
      status: 302,
      headers: {
        location: `https://${RAW_HOST}/welcome.do`,
        "set-cookie": [
          "JSESSIONID=8F3A1C0D9E7B6A5F4E3D2C1B0A998877; Path=/; Secure; HttpOnly",
          "glide_session_store=0A1B2C3D4E5F60718293A4B5C6D7E8F9; Path=/; Secure; HttpOnly",
          `glide_user_route=glide.9f8e7d6c5b4a; Domain=${RAW_HOST}; Path=/`,
          "BIGipServerpool_dev00000=2172915466.33598.0000; Path=/; Secure",
        ],
        server: "ServiceNow",
        "x-transaction-id": "a1b2c3d4e5f6",
      },
      body: "",
    },
  },
  "02-form.json": {
    request: { method: "GET", path: "/sys.scripts.do" },
    response: ok(
      `<html><head><script>var g_ck = 'c3f1e2d4a5b6978812ab34cd56ef7890a1b2c3d4e5f6';\n` +
        `window.NOW = {"user_name":"jane.doe","user_id":"${RAW_USER_SYS_ID}","user_display_name":"Jane Doe","email":"jane.doe@acme.org","node":"10.12.34.56","instance":"dev00000"};</script></head>\n` +
        `<body>Logged in as Jane Doe (jane.doe) on dev00000. <a href="sys_user.do?sys_id=${RAW_USER_SYS_ID}">profile</a> <a href="https://${RAW_HOST}/nav_to.do">home</a>\n` +
        `<form action="sys.scripts.do" method="post"><input type="hidden" name="sysparm_ck" value="c3f1e2d4a5b6978812ab34cd56ef7890a1b2c3d4e5f6">` +
        `<textarea name="script"></textarea><input type="submit" name="runscript" value="Run script"></form>\n` +
        `<!-- build glide-zurich-07-01-2025__patch2 -->\n</body></html>\n`,
      { "x-is-logged-in": "true" },
    ),
  },
  "03-script.json": {
    request: {
      method: "POST",
      path: "/sys.scripts.do",
      form: { script: "return gs.getUserName();", runscript: "Run script", sysparm_ck: "c3f1e2d4a5b6978812ab34cd56ef7890a1b2c3d4e5f6", sys_scope: "global" },
    },
    response: ok(
      `Script completed in scope global: script<PRE>*** Script: @@A4S:5f0c1e2d3b4a69788796a5b4c3d2e1f0:R@@&quot;jane.doe&quot;<BR/>*** Script: @@A4S:5f0c1e2d3b4a69788796a5b4c3d2e1f0:M@@{&quot;capture&quot;:{}}<BR/></PRE>`,
    ),
  },
  "04-logout.json": {
    request: { method: "GET", path: "/logout.do" },
    response: { status: 302, headers: { location: `https://${RAW_HOST}/navpage.do` }, body: "" },
  },
};
const RAW_SECRETS = [
  RAW_HOST,
  "dev00000",
  "jane.doe",
  "Jane Doe",
  "S3cret!pass",
  RAW_USER_SYS_ID,
  "8F3A1C0D9E7B6A5F4E3D2C1B0A998877",
  "0A1B2C3D4E5F60718293A4B5C6D7E8F9",
  "glide.9f8e7d6c5b4a",
  "2172915466",
  "c3f1e2d4a5b6978812ab34cd56ef7890a1b2c3d4e5f6",
  "10.12.34.56",
  "a1b2c3d4e5f6",
];

test("sanitizing a synthetic raw recording removes every secret pattern", async () => {
  const rawDir = tempDir("ai4snow-raw-");
  for (const [name, exchange] of Object.entries(RAW)) writeJson(path.join(rawDir, name), exchange);
  writeJson(path.join(rawDir, "scenario.json"), {
    synthetic: true,
    description: `raw capture of ${RAW_HOST}`,
    run: { argv: ["run", "--no-history"], stdin: "return gs.getUserName();" },
    expect: { exit: 0, json: { result: "jane.doe" } },
  });
  assert.ok(scanFixtureTree(rawDir).length > 0, "the raw recording trips the guard");

  const outDir = path.join(tempDir("ai4snow-sanitized-"), "scenario");
  let stdout = "";
  const exit = sanitizeMain([rawDir, "--out", outDir], { stdout: { write: (s) => (stdout += s) }, stderr: { write: () => {} } });
  assert.equal(exit, 0);

  assert.deepEqual(scanFixtureTree(outDir), []);
  const written = readdirSync(outDir)
    .map((f) => readFileSync(path.join(outDir, f), "utf8"))
    .join("\n");
  for (const secret of RAW_SECRETS) assert.ok(!written.includes(secret), `"${secret}" was removed`);
  assert.match(written, /glide-zurich-07-01-2025__patch2/, "the build tag is kept");
  assert.ok(!/"server"|x-transaction-id/.test(written), "headers outside the allow-list are dropped");
  for (const secret of RAW_SECRETS) assert.ok(!stdout.includes(secret), `the summary does not print "${secret}"`);
  for (const category of [
    "host",
    "instance name",
    "user name",
    "display name",
    "email",
    "cookie",
    "csrf token",
    "password",
    "user/session sys_id",
    "ip address",
    "header dropped",
  ]) {
    assert.match(stdout, new RegExp(`^  ${category.replace(/[/]/g, "\\/")}\\s+\\d+  `, "m"), `the summary lists ${category}`);
  }
  assert.equal(JSON.parse(readFileSync(path.join(outDir, "scenario.json"), "utf8")).sanitizerVersion, 1);

  // The sanitized recording is a replayable scenario.
  const env = testEnv();
  writeInstance(env, "fixture", { host: PLACEHOLDER.host, user: PLACEHOLDER.user, password: PLACEHOLDER.password });
  const replay = replayFetch(loadScenario(outDir));
  const { exit: runExit, json } = await runCli(["run", "--no-history", "-i", "fixture"], {
    env,
    fetchImpl: replay.fetchImpl,
    stdin: "return gs.getUserName();",
  });
  replay.assertComplete();
  assert.equal(runExit, 0);
  assert.equal(json.result, PLACEHOLDER.user);
});

test("sanitizing is deterministic and keeps user sys_ids consistent", () => {
  const entries = Object.entries(RAW).map(([name, exchange]) => ({ name, exchange }));
  const first = JSON.stringify(sanitizeScenario(entries).entries);
  assert.equal(JSON.stringify(sanitizeScenario(entries).entries), first);
  const ids = new Set(first.match(/sys_user\.do\?sys_id=([0-9a-f]{32})|\\"user_id\\":\\"([0-9a-f]{32})/g).map((m) => m.slice(-32)));
  assert.equal(ids.size, 1, "both mentions of the user's sys_id map to the same replacement");
  assert.notEqual(JSON.stringify(sanitizeScenario(entries, { salt: "other" }).entries), first, "the salt changes the replacement");
});
