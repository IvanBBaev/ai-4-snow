import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DENY_LIST_FILE, readDenyList, scanFixtureTree } from "./support/fixture-guard.mjs";
import { FIXTURES_ROOT, loadScenario, replayFetch } from "./support/replay.mjs";
import { tempDir } from "./support/tmp.mjs";
import { runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { main as sanitizeMain, PLACEHOLDER, sanitizeScenario } from "../scripts/sanitize-fixture.mjs";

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

test("committed fixtures pass the guard", () => {
  assert.deepEqual(scanFixtureTree(FIXTURES_ROOT), []);
});

test("the guard fails on planted bad fixtures (test of the test)", () => {
  const root = tempDir("ai4snow-guard-");
  writeFileSync(path.join(root, DENY_LIST_FILE), "# local only\nAcme Widgets Corp\n");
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
  writeFileSync(path.join(root, "bad/notes.md"), "Recorded from dev00000.service-now.com\n");
  writeJson(
    path.join(root, "good/clean.json"),
    get("/sys.scripts.do", ok(`<input name="sysparm_ck" value="${PLACEHOLDER.csrfToken}"> ${PLACEHOLDER.email} https://${PLACEHOLDER.host}/`)),
  );

  const byFile = rulesByFile(scanFixtureTree(root));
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
    "bad/notes.md": "instance host",
  };
  for (const [file, rule] of Object.entries(expected))
    assert.ok(byFile[file]?.has(rule), `${file} trips "${rule}" (got ${[...(byFile[file] ?? [])].join(", ") || "nothing"})`);
  assert.equal(byFile["good/clean.json"], undefined, "placeholders pass");
  assert.equal(byFile[DENY_LIST_FILE], undefined, "the deny-list itself is not scanned");
  assert.deepEqual(readDenyList(path.join(root, DENY_LIST_FILE)), ["Acme Widgets Corp"]);
  assert.deepEqual(readDenyList(path.join(root, "missing")), [], "the deny-list is optional");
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
    response: ok(`Script completed in scope global: script<PRE>*** Script: @@A4S:5f0c1e2d3b4a69788796a5b4c3d2e1f0:R@@&quot;jane.doe&quot;<BR/></PRE>`),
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
