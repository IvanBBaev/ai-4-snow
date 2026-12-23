import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { historyFile } from "../build/history.js";
import { createSource } from "../build/analyzer/source.js";
import { SECRET_REDACTION_RULE } from "../build/analyzer/policy/prerun.js";
import { maskLine, REDACTED, REDACTION_RULE, redactLogs, redactRun, redactValue, secretsAllowed } from "../build/redact.js";
import { dataDir, runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { fakeFetch, scriptError, scriptResult, scriptsBackground } from "./support/fake-fetch.mjs";
import { tempDir } from "./support/tmp.mjs";

const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl";
const PASSWORD = "pw-canary-4711";

// ---------------------------------------------------------------------------------------
// Unit

test("the rule whose --allow shows secrets is the policy's: redact.ts holds its name and imports nothing of the analyzer (FIX-160)", () => {
  assert.equal(REDACTION_RULE, SECRET_REDACTION_RULE);
  assert.equal(secretsAllowed([SECRET_REDACTION_RULE], false), true);
  assert.equal(secretsAllowed([SECRET_REDACTION_RULE], true), false);
});

test("values under secret keys are redacted at any depth; the input is not changed", () => {
  const input = { password: PASSWORD, token: JWT, rows: [{ number: "INC1", clientSecret: "s3", user: { api_key: "k" } }], count: 2 };
  const { value, redactions } = redactValue(input);
  assert.deepEqual(value, { password: REDACTED, token: REDACTED, rows: [{ number: "INC1", clientSecret: REDACTED, user: { api_key: REDACTED } }], count: 2 });
  assert.equal(redactions, 4);
  assert.equal(input.password, PASSWORD);
});

test("keys that only contain a secret word, and empty or boolean values, are kept", () => {
  const input = { password_needs_reset: true, token_type: "bearer", passed: 3, bypass: "x", password: "", secret: null, has_token: false, tokens: 2 };
  assert.deepEqual(redactValue(input), { value: input, redactions: 0 });
});

test("a secret key hides a whole object or array; a __proto__ key stays a plain key", () => {
  const input = JSON.parse('{"token":{"value":"x","expires":1},"keys":[],"__proto__":{"password":"p"}}');
  const { value, redactions } = redactValue(input);
  assert.equal(redactions, 2);
  assert.equal(value.token, REDACTED);
  assert.equal(Object.getPrototypeOf(value), Object.prototype);
  assert.deepEqual(Object.getOwnPropertyDescriptor(value, "__proto__").value, { password: REDACTED });
});

test("a credential that is a name in a result is masked; two of one object stay two entries, and other names stay (B-241)", () => {
  const [one, two] = ["a", "b"].map((end) => `Bearer abcdefghijklmnop0123${end}`);
  const counts = { [one]: 1, [two]: 2, "Network / Wi-Fi": 3, u_note: { [one]: "x" }, [`${REDACTED} (2)`]: 4 };
  const { value, redactions } = redactValue({ counts });
  assert.deepEqual(value, {
    counts: { [REDACTED]: 1, [`${REDACTED} (3)`]: 2, "Network / Wi-Fi": 3, u_note: { [REDACTED]: "x" }, [`${REDACTED} (2)`]: 4 },
  });
  assert.equal(redactions, 3);
  assert.deepEqual(redactValue(value), { value, redactions: 0 }, "a masked result stays as it is");
  const taken = redactValue({ [JWT]: 1, [REDACTED]: 2, [`${REDACTED} (2)`]: 3 }).value;
  assert.deepEqual(taken, { [`${REDACTED} (3)`]: 1, [REDACTED]: 2, [`${REDACTED} (2)`]: 3 }, "a name that is there already keeps its value");
});

test("the shape of a result above the cap has its names masked, also what a cut left of one; its texts stay (B-241)", () => {
  const cut = `${"Zq7x".repeat(16)}\u2026`;
  const shape = { password: "string", [JWT]: `object {n,${JWT},${cut}}`, [cut]: "number", "\u2026": "12 more keys" };
  const { capped } = redactRun({ returned: false, logs: [], capped: { chars: 9000, shape } });
  assert.deepEqual(capped, {
    chars: 9000,
    shape: { password: "string", [REDACTED]: `object {n,${REDACTED},${REDACTED}\u2026}`, [`${REDACTED}\u2026`]: "number", "\u2026": "12 more keys" },
  });
  const short = redactRun({ returned: false, logs: [], capped: { chars: 9000, shape: `object {${"ab ".repeat(17)}Zq7MkEf\u2026,n}` } });
  assert.equal(short.capped.shape, `object {${"ab ".repeat(17)}${REDACTED}\u2026,n}`, "the last run before the cut, when it has a digit");
  const words = redactRun({ returned: false, logs: [], capped: { chars: 9000, shape: { ["ab ".repeat(20) + "wor\u2026"]: "number" } } });
  assert.deepEqual(words.capped.shape, { ["ab ".repeat(20) + "wor\u2026"]: "number" }, "a plain word stays");
  const listed = redactRun({ returned: false, logs: [], capped: { chars: 9000, shape: `array(3) of {u_note,${JWT}}` } });
  assert.equal(listed.capped.shape, `array(3) of {u_note,${REDACTED}}`);
});

test("the script's own lines around a compile error are masked, and code without a secret stays (B-241)", () => {
  const source = ["if (token == null) {", `var password = '${PASSWORD} with spaces';`, "var password = current.u_password;"];
  const { error } = redactRun({ returned: false, logs: [], error: { kind: "compile", message: "syntax error", line: 2, source } });
  assert.deepEqual(error, {
    kind: "compile",
    message: "syntax error",
    line: 2,
    source: [`if (token == ${REDACTED} {`, `var password = '${REDACTED}';`, source[2]],
  });
});

test("credential-like values are redacted whatever their key, also inside text", () => {
  const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----";
  const { value, redactions } = redactValue({
    header: "Bearer abc.def",
    note: `sent ${JWT} to the API`,
    cert: `key: ${pem} end`,
    list: ["Basic Zm9vOmJhcg=="],
  });
  assert.deepEqual(value, { header: REDACTED, note: `sent ${REDACTED} to the API`, cert: REDACTED, list: [REDACTED] });
  assert.equal(redactions, 4);
  assert.deepEqual(redactValue(JWT), { value: REDACTED, redactions: 1 });
});

test("ordinary text is kept: key-value pairs are redacted in logs only", () => {
  const text = "Reset password: done for the Bearer of the ticket";
  assert.deepEqual(redactValue({ short_description: text }).value, { short_description: text });
  const logs = redactLogs(["password=hunter2x", 'cfg {"api_key": "k1"}', "token: abc, user: bob", "3 tokens=5", text]);
  assert.deepEqual(logs.value, [
    `password=${REDACTED}`,
    `cfg {"api_key": "${REDACTED}"}`,
    `token: ${REDACTED}, user: bob`,
    "3 tokens=5",
    `Reset password: ${REDACTED} for the Bearer of the ticket`,
  ]);
  assert.equal(logs.redactions, 4);
});

test("a result nested deeper than the walk limit is redacted whole (fail closed)", () => {
  let deep = { leaf: "x" };
  for (let i = 0; i < 300; i++) deep = { next: deep };
  const { value, redactions } = redactValue(deep);
  let node = value;
  while (typeof node === "object") node = node.next;
  assert.equal(node, REDACTED);
  assert.equal(redactions, 1);
});

test("redactRun keeps a missing result missing; secrets are allowed only off protected instances", () => {
  assert.deepEqual(redactRun({ returned: false, logs: [`Bearer ${JWT}`] }), { logs: [REDACTED], redactions: 1 });
  assert.equal(secretsAllowed(["DATA-SECRET-FIELD"], false), true);
  assert.equal(secretsAllowed(["DATA-SECRET-FIELD"], true), false);
  assert.equal(secretsAllowed(["SIDE-OUTBOUND"], false), false);
});

test("text from a local file: a secret-named value is masked whole, quoted or not, wherever it stands (B-251)", () => {
  const cases = [
    ["SN_PASSWORD=p@ss w0rd;x,y", `SN_PASSWORD=${REDACTED}`],
    ["export DB_PASS='a b'", `export DB_PASS='${REDACTED}'`],
    ['{"client_secret": "a \\" b", "user": "bob"}', `{"client_secret": "${REDACTED}", "user": "bob"}`],
    ["aws_secret_access_key = wJalr/XUtn", `aws_secret_access_key = ${REDACTED}`],
    ['cfg["client_secret"] = "S3cr3t-xyz";', `cfg["client_secret"] = "${REDACTED}";`],
    ["cfg[ 'password' ] = 'hunter2';", `cfg[ 'password' ] = '${REDACTED}';`],
    ["if (gr.api_key != 'k-1') gs.info(1);", `if (gr.api_key != '${REDACTED}') gs.info(1);`],
    ["gr.setValue('user_password', 'Pa ss;w,rd');", `gr.setValue('user_password', '${REDACTED}');`],
    ["mypassword: x y", `mypassword: ${REDACTED}`],
    ["DB_URL=postgres://admin:S3cr@t@db:5432/app", `DB_URL=postgres://admin:${REDACTED}@db:5432/app`],
    [`Authorization: Bearer ${JWT}`, `Authorization: ${REDACTED}`],
    [`pwd: "unterminated ${PASSWORD}`, `pwd: "${REDACTED}`],
  ];
  for (const [text, masked] of cases) assert.equal(maskLine(text), masked, text);
  // Not secrets: names that only contain a secret word, empty values, reads without a value.
  for (const text of ["password_needs_reset=true; token_type=bearer", 'if (token == "") return;', "if (gr.password.nil()) return;", "SN_PASSWORD="]) {
    assert.equal(maskLine(text), text);
  }
});

test("a finding's snippet is masked before it is cut to its window, so a cut never frees a secret from its name", () => {
  const line = `  var cfg = { password: "${PASSWORD} ${"x".repeat(150)}", n: ${"1 + ".repeat(40)}1 };`;
  const source = createSource(`var a = 1;\n${line}`);
  for (const column of [3, 40, 120, line.length - 3]) {
    const snippet = source.snippet(2, column);
    assert.ok(!snippet.includes(PASSWORD) && !snippet.includes("xxxx"), `column ${column}: ${snippet}`);
  }
  assert.equal(source.snippet(1), "var a = 1;");
});

// ---------------------------------------------------------------------------------------
// CLI: stdout, spill files and history

function setup() {
  const env = testEnv();
  writeInstance(env, "dev");
  writeInstance(env, "prod", { protected: true });
  const dir = tempDir("ai4snow-redact-");
  const script = path.join(dir, "q.js");
  writeFileSync(script, "return 1;");
  return { env, script, dir };
}

const SECRET_RESULT = { password: PASSWORD, token: JWT, number: "INC0001" };
const answers = (post = scriptResult(SECRET_RESULT, [`password=${PASSWORD}`])) => fakeFetch(scriptsBackground(post)).fetchImpl;
const history = (env, name = "dev") => readFileSync(historyFile(name, dataDir(env)), "utf8");

test("a result with {password, token} is redacted on stdout, kept out of history, and the run still exits 0", async () => {
  const { env, script } = setup();
  const { exit, json, stdout } = await runCli(["run", script, "-i", "dev"], { env, fetchImpl: answers() });
  assert.equal(exit, 0);
  assert.equal(json.ok, true);
  assert.deepEqual(json.result, { password: REDACTED, token: REDACTED, number: "INC0001" });
  assert.deepEqual(json.logs, [`password=${REDACTED}`]);
  assert.equal(json.redactions, 3);
  assert.ok(!stdout.includes(PASSWORD) && !stdout.includes(JWT));
  const text = history(env);
  assert.ok(!text.includes(PASSWORD) && !text.includes(JWT));
  assert.ok(!text.includes("INC0001"), "history keeps no result values (B-252)");
});

test("text under the name of a credential header or a session is redacted; an object, a number and a like name are kept (B-240)", () => {
  const input = {
    headers: { Authorization: "plain words", "Set-Cookie": ["a", "b"], g_ck: "x", Accept: "text/html" },
    cookie: { domain: "example.com" },
    authorization: 3,
    authorization_type: "basic",
  };
  const { value, redactions } = redactValue(input);
  assert.deepEqual(value, { ...input, headers: { Authorization: REDACTED, "Set-Cookie": REDACTED, g_ck: REDACTED, Accept: "text/html" } });
  assert.equal(redactions, 3);
});

test("a run keeps the sys_ids in its own instance's URLs and masks a 32-hex segment of another host's (B-240)", async () => {
  const { env, script } = setup();
  const id = "0123456789abcdef".repeat(2);
  const own = `https://dev1.service-now.com/x_acme_app/${id}`;
  const other = (last) => `https://api.example.com/v1/${last}`;
  const post = scriptResult({ own, other: other(id) }, [`see ${own} and ${other(id)}`]);
  const { exit, json } = await runCli(["run", script, "-i", "dev"], { env, fetchImpl: answers(post) });
  assert.equal(exit, 0);
  assert.deepEqual(json.result, { own, other: other(REDACTED) });
  assert.deepEqual(json.logs, [`see ${own} and ${other(REDACTED)}`]);
});

test("--out and the truncated spill hold the redacted document", async () => {
  const { env, script, dir } = setup();
  const out = path.join(dir, "full.json");
  const viaOut = await runCli(["run", script, "-i", "dev", "--out", out], { env, fetchImpl: answers() });
  assert.equal(viaOut.exit, 0);
  assert.equal(viaOut.json.truncated, true);
  assert.equal(viaOut.json.redactions, 3);
  const file = readFileSync(out, "utf8");
  assert.ok(!file.includes(PASSWORD) && !file.includes(JWT));
  assert.equal(JSON.parse(file).result.password, REDACTED);

  const rows = Array.from({ length: 400 }, (_, i) => ({ number: `INC${i}`, password: PASSWORD }));
  const spilled = await runCli(["run", script, "-i", "dev"], { env, fetchImpl: answers(scriptResult({ rows })) });
  assert.equal(spilled.json.truncated, true);
  assert.equal(spilled.json.redactions, 400);
  assert.ok(!spilled.stdout.includes(PASSWORD));
  assert.ok(!readFileSync(spilled.json.out, "utf8").includes(PASSWORD));
});

test("redaction never changes the exit code of a failed script", async () => {
  const { env, script } = setup();
  const failed = answers(scriptError({ message: "boom" }, [`token: ${PASSWORD}`]));
  const { exit, json } = await runCli(["run", script, "-i", "dev"], { env, fetchImpl: failed });
  assert.equal(exit, 1);
  assert.equal(json.failure, "script");
  assert.deepEqual(json.logs, [`token: ${REDACTED}`]);
  assert.equal(json.redactions, 1);
});

test("--allow DATA-SECRET-FIELD shows secrets for that run only; history and protected instances stay redacted", async () => {
  const { env, script } = setup();
  const allowed = await runCli(["run", script, "-i", "dev", "--allow", "DATA-SECRET-FIELD"], { env, fetchImpl: answers() });
  assert.equal(allowed.exit, 0);
  assert.deepEqual(allowed.json.result, SECRET_RESULT);
  assert.equal(allowed.json.redactions, undefined);
  assert.ok(!history(env).includes(PASSWORD), "history is always redacted");

  const again = await runCli(["run", script, "-i", "dev"], { env, fetchImpl: answers() });
  assert.equal(again.json.result.password, REDACTED);

  const prod = await runCli(
    ["run", script, "-i", "prod", "--allow", "DATA-SECRET-FIELD", "--allow-protected", "--reason", "user confirmed", "--ticket", "CHG1"],
    {
      env,
      fetchImpl: answers(),
    },
  );
  assert.equal(prod.exit, 0);
  assert.equal(prod.json.result.password, REDACTED);
  assert.ok(!prod.stdout.includes(PASSWORD));
});
