// Masking (src/mask.ts, B-250; OD-21 P9, the first part of masking v2): the URL rule, the
// comparison tokenizer, encoded-query terms and run logs over a planted-secret corpus with
// negatives (sys_ids, GUIDs, hashes, encoded queries, ${…}), properties of the tokenizer, the
// masking version, and the corpus through discover into every place the knowledge keeps or shows
// a value: the TSV files, raw/, index.db, pages, kb views and kb grep. A build made before B-250
// is masked again when shown, and kb warns once.
//
// No committed file holds a real-looking token (secret scanners): the planted secrets are built
// at run time from a seeded generator and split vendor prefixes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isSecretFieldName, secretTextPatterns, secretValueKind } from "../build/analyzer/api.js";
import { MARKER, MASK_VERSION, maskColumn, maskText, maskUrl } from "../build/mask.js";
import { redactLogs, redactValue } from "../build/redact.js";
import { DATASETS } from "../build/knowledge/extract.js";
import { sqliteStatus } from "../build/knowledge/index-db.js";
import { pagesDir, parsePage, readManifest } from "../build/knowledge/pages/core.js";
import { currentBuild, knowledgeDir, RAW_DIR, writeKnowledge } from "../build/knowledge/store.js";
import { dataDir, runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "./support/fake-fetch.mjs";
import { keysetPage, pageRequest, plausible } from "./support/knowledge.mjs";

const M = MARKER;

// --- planted values ----------------------------------------------------------------------

function mulberry32(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(250);
const chars = (alphabet, n) => Array.from({ length: n }, () => alphabet[Math.floor(rand() * alphabet.length)]).join("");
const B62 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const HEX = "0123456789abcdef";
const DIGITS = "0123456789";
const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
/** A key-like token: letters and digits mixed, starting with a fixed marker so it is easy to spot. */
const token = (n, alphabet = B62) => `Zq7${chars(alphabet, n - 3)}`;
const hex = (n) => chars(HEX, n);
const guid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`;
// Vendor prefixes, split so that no committed line looks like a token.
const SK_LIVE = ["sk", "live", ""].join("_");
const SK_PROJ = ["sk", "proj", ""].join("-");
const AKIA = ["AK", "IA"].join("");
const XOXB = ["xo", "xb-"].join("");

/** Every planted secret; none may appear in a stored file or a kb output. */
const SECRETS = [];
const secret = (value) => (SECRETS.push(value), value);

const SLACK = `https://hooks.slack.com/services/T${secret(chars(UPPER, 10))}/B${secret(chars(UPPER, 10))}/${secret(token(24))}`;
const TEAMS_IDS = [guid(), guid(), hex(32), guid()];
const DISCORD = [chars(DIGITS, 18), secret(token(68, `${B62}-_`))];
const TELEGRAM = `${chars(DIGITS, 10)}:AA${secret(token(33, `${B62}-_`))}`;
const SYS_ID = hex(32);
const GUID = guid();
const HASH = hex(64);

// [what, input, expected]: the URL rule (maskUrl, OD-21 P9).
const URLS = [
  ["Slack webhook", SLACK, `https://hooks.slack.com/services/${M}`],
  [
    "Teams webhook",
    `https://acme.webhook.office.com/webhookb2/${TEAMS_IDS[0]}@${TEAMS_IDS[1]}/IncomingWebhook/${secret(TEAMS_IDS[2])}/${TEAMS_IDS[3]}`,
    `https://acme.webhook.office.com/webhookb2/${M}`,
  ],
  [
    "Office connector",
    `https://outlook.office.com/webhook/${guid()}@${guid()}/IncomingWebhook/${secret(hex(32))}/${guid()}`,
    `https://outlook.office.com/webhook/${M}`,
  ],
  ["Discord webhook", `https://discord.com/api/webhooks/${DISCORD[0]}/${DISCORD[1]}`, `https://discord.com/api/webhooks/${M}`],
  ["Telegram bot token", `https://api.telegram.org/bot${TELEGRAM}/sendMessage`, `https://api.telegram.org/${M}/sendMessage`],
  ["Zapier hook", `https://hooks.zapier.com/hooks/catch/${chars(DIGITS, 7)}/${secret(token(9))}/`, `https://hooks.zapier.com/hooks/${M}/`],
  ["/hook/<32 hex>", `https://chat.example.com/hook/${secret(hex(32))}`, `https://chat.example.com/hook/${M}`],
  ["Stripe key in the path", `https://api.example.com/v1/${SK_LIVE}${secret(token(24))}/charges`, `https://api.example.com/v1/${M}/charges`],
  ["OpenAI-style key in the path", `https://api.example.com/v1/${SK_PROJ}${secret(token(40))}/models`, `https://api.example.com/v1/${M}/models`],
  ["AWS access key in the path", `https://s3.example.com/${AKIA}${secret(chars(UPPER, 16))}/bucket`, `https://s3.example.com/${M}/bucket`],
  ["Slack token in the path", `https://slack.example.com/api/${XOXB}${chars(DIGITS, 12)}-${secret(token(24))}/post`, `https://slack.example.com/api/${M}/post`],
  [
    "key after a key segment",
    `https://maker.ifttt.com/trigger/door_open/with/key/${secret(token(22))}`,
    `https://maker.ifttt.com/trigger/door_open/with/key/${M}`,
  ],
  ["high-entropy segment", `https://files.example.com/share/${secret(token(32))}/download`, `https://files.example.com/share/${M}/download`],
  ["name=value segment", `https://api.example.com/auth/apikey=${secret(token(16))}/items`, `https://api.example.com/auth/apikey=${M}/items`],
  ["matrix parameter", `https://shop.example.com/cart;jsessionid=${secret(hex(32).toUpperCase())}/view`, `https://shop.example.com/cart;jsessionid=${M}/view`],
  [
    "Azure Functions ?code=",
    `https://acme-fn.azurewebsites.net/api/orders?code=${secret(token(40))}==&clientId=default`,
    `https://acme-fn.azurewebsites.net/api/orders?code=${M}&clientId=${M}`,
  ],
  [
    "subscription-key",
    `https://api.example.com/v2/orders?subscription-key=${secret(hex(32))}&page=2`,
    `https://api.example.com/v2/orders?subscription-key=${M}&page=${M}`,
  ],
  ["e-mail address in the path", `https://api.example.com/users/${secret("jane.doe")}@example.com/profile`, `https://api.example.com/users/${M}/profile`],
  ["encoded e-mail address", "https://api.example.com/users/jane.doe%40example.com/profile", `https://api.example.com/users/${M}/profile`],
  [
    "user info, query values and the fragment",
    `https://svc:${secret(token(12))}@api.example.com:8443/v2/orders?page=2#access_token=${secret(token(30))}`,
    `https://${M}@api.example.com:8443/v2/orders?page=${M}#${M}`,
  ],
  ["PagerDuty events key", `https://events.pagerduty.com/integration/${secret(hex(32))}/enqueue`, `https://events.pagerduty.com/integration/${M}`],
  ["no scheme", SLACK.replace("https://", ""), `hooks.slack.com/services/${M}`],
  ["placeholder base", `\${base_url}/hooks/${secret(token(24))}?token=${secret(token(20))}`, `\${base_url}/hooks/${M}?token=${M}`],
];

// Negatives: nothing to mask.
const URL_NEGATIVES = [
  `https://acme.example.com/api/now/table/incident/${SYS_ID}`,
  `https://api.example.com/tenants/${GUID}/items`,
  "${base_url}/api/${version}/orders/${sys_id}?limit=${limit}&offset=#${anchor}",
  "https://api.example.com/v1/getAllActiveIncidentsByAssignmentGroup",
  "https://api.example.com/api/x_acme_work_order_management/v2/incident-management-endpoint",
  "https://api.example.com/oauth/token/refresh",
  "https://api.example.com/orders/12345678901234567890",
  `https://registry.example.com/v2/blobs/sha256:${HASH}`,
  "https://[2001:db8::1]:8443/api/v1/items/",
  "https://api.example.com:8443/v2/orders/",
];

// [mode, input, expected]: conditions (an encoded query, or JavaScript and other free text).
const TEXTS = [
  ["text", `current.u_token == "${secret(token(20))}"`, `current.u_token == "${M}"`],
  ["text", `current.u_api_key != "${secret(token(20))}" && gs.hasRole("itil")`, `current.u_api_key != "${M}" && gs.hasRole("itil")`],
  ["text", `password === '${secret("Hunter2-x")}'`, `password === '${M}'`],
  ["text", `current.getValue("u_token") != '${secret(token(14))}'`, `current.getValue("u_token") != '${M}'`],
  ["query", `u_token=${secret(token(12))}^state=1`, `u_token=${M}^state=1`],
  [
    "query",
    `active=true^u_api_keyLIKE${secret(token(10))}^ORu_password!=${secret(token(8))}@${secret(token(8))}^NQstate=2`,
    `active=true^u_api_keyLIKE${M}^ORu_password!=${M}@${M}^NQstate=2`,
  ],
  ["query", `u_tokenIN${secret(token(9))},${secret(token(9))}^active=true`, `u_tokenIN${M},${M}^active=true`],
  ["query", `u_client_secret=${secret("my secret value")}^state=1`, `u_client_secret=${M}^state=1`],
  [
    "text",
    `var r = new sn_ws.RESTMessageV2(); r.setBasicAuth("svc", "${secret("S3cr3t!x")}"); r.setRequestHeader("X-API-Key", "${secret(token(20))}");`,
    `var r = new sn_ws.RESTMessageV2(); r.setBasicAuth("svc", "${M}"); r.setRequestHeader("X-API-Key", "${M}");`,
  ],
  [
    "text",
    `gr.addQuery('u_token', '=', '${secret(token(12))}'); gr.addQuery('u_client_secret', '${secret(token(12))}');`,
    `gr.addQuery('u_token', '=', '${M}'); gr.addQuery('u_client_secret', '${M}');`,
  ],
  ["text", `{"client_secret": "${secret(token(16))}", "user": "bob"}`, `{"client_secret": "${M}", "user": "bob"}`],
  [
    "text",
    `DefaultEndpointsProtocol=https;AccountName=acme;AccountKey=${secret(token(40))}==;EndpointSuffix=core.windows.net`,
    `DefaultEndpointsProtocol=https;AccountName=acme;AccountKey=${M};EndpointSuffix=core.windows.net`,
  ],
  [
    "query",
    `u_aws=${AKIA}${secret(chars(UPPER, 16))}^u_slack=${XOXB}${secret(`${chars(DIGITS, 10)}-${token(20)}`)}^u_stripe=${SK_LIVE}${secret(token(24))}^u_ai=${SK_PROJ}${secret(token(40))}`,
    `u_aws=${M}^u_slack=${M}^u_stripe=${M}^u_ai=${M}`,
  ],
  ["query", `u_endpoint=${SLACK}^active=true`, `u_endpoint=https://hooks.slack.com/services/${M}^active=true`],
  ["text", `u_header=Bearer ${secret(token(32))}`, `u_header=${M}`],
  // Names the analyzer's fieldNames treat as secret, line breaks around the operator, value methods and calls around the name.
  ["text", `gs.getProperty("x_acme.api.key") == "${secret(token(16))}"`, `gs.getProperty("x_acme.api.key") == "${M}"`],
  ["query", `u_pass=${secret("hunter2xyz")}^active=true`, `u_pass=${M}^active=true`],
  ["text", `token:\n  ${secret(token(14))}`, `token:\n  ${M}`],
  ["text", `password =\r\n${secret("hunter2xyz-a")}`, `password =\r\n${M}`],
  ["text", `token\n= "${secret(token(14))}"`, `token\n= "${M}"`],
  ["text", `{\n "password":\n "${secret("hunter2xyz-b")}"}`, `{\n "password":\n "${M}"}`],
  ["text", `current.u_token.toString() == "${secret(token(14))}"`, `current.u_token.toString() == "${M}"`],
  ["text", `current.u_token.getDisplayValue() != "${secret(token(14))}"`, `current.u_token.getDisplayValue() != "${M}"`],
  ["text", `String(current.u_api_key) == "${secret(token(14))}"`, `String(current.u_api_key) == "${M}"`],
  // A literal that only looks like a member or a call is still masked.
  ["text", `current.u_token == ${secret("Zq7.Secret")}`, `current.u_token == ${M}`],
  ["text", `password=${secret("ab(cd-x")}`, `password=${M}`],
  // A string conversion and chained value methods after the name; literals joined to a value, or a call's default.
  ["text", `current.u_token + '' == '${secret(token(14))}'`, `current.u_token + '' == '${M}'`],
  ["text", `current.u_token.toString().trim() == '${secret(token(14))}'`, `current.u_token.toString().trim() == '${M}'`],
  ["text", `password = current.u_x + "${secret(token(14))}";`, `password = current.u_x + "${M}";`],
  ["text", `current.u_token == gs.getProperty('x.token', '${secret(token(14))}')`, `current.u_token == gs.getProperty('x.token', '${M}')`],
  [
    "text",
    `var pwd = gs.getProperty('x_acme.db.name', '${secret(token(14))}') || '${secret(token(14))}';`,
    `var pwd = gs.getProperty('x_acme.db.name', '${M}') || '${M}';`,
  ],
  ["text", `token = '${secret("Zq7-part")}' + '${secret("Zq7-rest")}'`, `token = '${M}' + '${M}'`],
  ["text", `password = String(current.u_x || '${secret(token(14))}').trim()`, `password = String(current.u_x || '${M}').trim()`],
  // A number is masked after every secret name (a PIN, an OTP); only a count after a bare `pass` stays (run logs).
  ["text", "password=123456", `password=${M}`],
  ["text", "pwd = 5", `pwd = ${M}`],
  ["text", "token: 482913", `token: ${M}`],
  ["text", "pin_token=4821", `pin_token=${M}`],
  ["text", "current.u_password == 123456", `current.u_password == ${M}`],
  // After a comparison the value ends before `?`, `||` and `??`: the branches stay. After an assignment they are the value.
  ["text", `current.u_api_key == "${secret(token(18))}" ? "active=true" : "active=false"`, `current.u_api_key == "${M}" ? "active=true" : "active=false"`],
  [
    "query",
    `javascript:current.u_api_key == "${secret(token(18))}" ? "active=true" : "active=false"`,
    `javascript:current.u_api_key == "${M}" ? "active=true" : "active=false"`,
  ],
  ["text", `current.u_token == '${secret(token(14))}' ? gs.getMessage('Valid') : 'Invalid'`, `current.u_token == '${M}' ? gs.getMessage('Valid') : 'Invalid'`],
  ["text", `password = current.u_x ? '${secret(token(14))}' : '${secret(token(14))}'`, `password = current.u_x ? '${M}' : '${M}'`],
  // The rest of a value is read after a kept part too.
  ["text", `password = '' + '${secret(token(14))}'`, `password = '' + '${M}'`],
  ["text", `password = '\${pw}' + '${secret(token(14))}'`, `password = '\${pw}' + '${M}'`],
  ["text", `token = null || '${secret(token(14))}'`, `token = null || '${M}'`],
  ["text", `password = '${M}' + '${secret(token(14))}'`, `password = '${M}' + '${M}'`],
  // `,` after a quoted name is an operator in a call's arguments or a pair, not in a list of names.
  ["text", `var headers = [["X-API-Key","${secret(token(18))}"]];`, `var headers = [["X-API-Key","${M}"]];`],
  // Inside a call the joins belong to the compared value.
  ["text", `current.u_token == String(current.u_x || '${secret(token(14))}')`, `current.u_token == String(current.u_x || '${M}')`],
  ["text", `foo(gr.u_token, current.u_token == '${secret(token(14))}')`, `foo(gr.u_token, current.u_token == '${M}')`],
];

const TEXT_NEGATIVES = [
  ["query", `assigned_to=${SYS_ID}^sys_id=${GUID}^u_checksum=${HASH}^active=true^priority<=2^ORstate=6^EQ`],
  ["query", "short_descriptionLIKEpassword=^active=true"],
  ["query", "password_needs_reset=true^token_type=bearer^u_tokens=5"],
  ["query", "javascript:new x_acme_app.Refs().approvers(current.u_token_type)"],
  ["query", "sys_created_onONToday@javascript:gs.beginningOfToday()@javascript:gs.endOfToday()^u_keywordsLIKEtoken"],
  ["text", "inc_sys_id=tsla_task AND tsla_stage='in_progress'"],
  ["text", 'current.u_token.nil() || current.u_token == ""'],
  // Code, not a literal: another field, a property read, a call; a field compared with another field.
  ["text", "current.u_token == previous.u_token"],
  ["text", "current.u_token != gs.getProperty('x_acme.token.name')"],
  ["text", "if (current.u_api_key == gr.u_old_api_key) answer = getToken();"],
  ["query", "u_tokenSAMEASu_old_token^active=true"],
  // An index, a small number, a printed object, a type check.
  ["text", "var token = parts[1];"],
  ["text", "token: [object GlideRecord]"],
  ["text", "current.u_token == gs.getProperty('x_acme.token.name') || 'fallback'"],
  ["text", 'var fields = ["password", "token", "name"];'],
  ["text", "typeof current.u_token == 'string'"],
];

// [input, expected]: run log lines (redactLogs).
const LOGS = [
  [`token == "${secret(token(12))}"`, `token == "${M}"`],
  [`password === '${secret("Hunter2-y")}' done`, `password === '${M}' done`],
  [`u_api_key != ${secret(token(12))}`, `u_api_key != ${M}`],
  [`password=p@ss${secret(token(10))}!`, `password=${M}`],
  [
    `curl https://svc:${secret(token(10))}@api.example.com/x?page=2&access_token=${secret(token(16))}`,
    `curl https://${M}@api.example.com/x?page=2&access_token=${M}`,
  ],
  [`posted to ${SLACK} ok`, `posted to https://hooks.slack.com/services/${M} ok`],
  [`key ${AKIA}${secret(chars(UPPER, 16))} rotated`, `key ${M} rotated`],
  [`db_pass=${secret("hunter2xyz-c")}`, `db_pass=${M}`],
  // Only the analyzer's fieldNames know camelCase `dbPass` (as `db_pass`).
  [`dbPass: ${secret("hunter2xyz-e")}`, `dbPass: ${M}`],
  [`x_acme.access.key: ${secret(token(14))}`, `x_acme.access.key: ${M}`],
  [`token:\n  ${secret(token(14))}`, `token:\n  ${M}`],
  // A JSON body inside a JSON string, and a JSON-escaped URL.
  [`{"body":"{\\"client_secret\\":\\"${secret(token(18))}\\",\\"user\\":\\"bob\\"}"}`, `{"body":"{\\"client_secret\\":\\"${M}\\",\\"user\\":\\"bob\\"}"}`],
  [`fetch https:\\/\\/admin:${secret("hunter2-d")}@host.example.com\\/a ok`, `fetch https:\\/\\/${M}@host.example.com\\/a ok`],
  // In a log line a value is data: one shaped like code is masked too (only a member of a script object, `current.x`, is code there).
  [`password=${secret("Summer.of_2024")}`, `password=${M}`],
  [`pwd=${secret("Welcome.to_2025!")}`, `pwd=${M}`],
  [`Password=${secret("john.doe_1990")};Server=x`, `Password=${M};Server=x`],
  [`api_key=${secret("Zq7Abc(prod)")}`, `api_key=${M}`],
  [`token=${secret("Zq7abc(len")} 32)`, `token=${M} 32)`],
  ["password=123456", `password=${M}`],
  ["token: 482913 (one-time)", `token: ${M} (one-time)`],
  ["pin_token=4821", `pin_token=${M}`],
  ["check current.u_password == 123456", `check current.u_password == ${M}`],
  ["pass=4821", `pass=${M}`],
];
const LOG_NEGATIVES = [
  `query: active=true^priority=1^assigned_to=${SYS_ID}`,
  "3 tokens=5",
  "token_type=bearer",
  `checksum ${HASH}`,
  `tenant ${GUID}`,
  "Tests pass: 5, fail: 0",
  "token: [object GlideRecord]",
  "condition: current.u_token == previous.u_token",
  'fields: ["sys_id","password","short_description"]',
];

// --- unit: the corpus --------------------------------------------------------------------------

test("URLs keep scheme, host, port and path; user info, query values and the fragment go; webhook, token and high-entropy segments are masked", () => {
  for (const [what, input, expected] of URLS) {
    assert.equal(maskUrl(input), expected, what);
    assert.equal(maskUrl(expected), expected, `${what}: masking twice changes nothing`);
  }
  for (const input of URL_NEGATIVES) assert.equal(maskUrl(input), input, input);
  // A value with white space is masked as text; the quoted marker it leaves is kept as one URL the next time.
  const spaced = maskUrl(`current.u_token="${secret("Zq7spaced")} [object Foo]:=x`);
  assert.equal(spaced, `current.u_token="${M}`);
  assert.equal(maskUrl(spaced), spaced);
});

test("conditions: the literal after a secret-named identifier, vendor tokens and URLs are masked; the rest of the text and the query stay", () => {
  for (const [mode, input, expected] of TEXTS) {
    assert.equal(maskText(input, mode), expected, input);
    assert.equal(maskText(expected, mode), expected, `${input}: masking twice changes nothing`);
  }
  for (const [mode, input] of TEXT_NEGATIVES) assert.equal(maskText(input, mode), input, input);
  assert.equal(maskColumn("query", "u_token=x1y2z3^state=1"), `u_token=${M}^state=1`, "u_token=x^state=1 keeps ^state=1");
  assert.equal(maskColumn("url", "https://user:pw@api.example.com/x"), `https://${M}@api.example.com/x`);
});

test("run logs: comparisons, credentials in URLs, webhook paths and vendor tokens are masked; result strings keep name=value pairs (B-216)", () => {
  const { value, redactions } = redactLogs([...LOGS.map(([input]) => input), ...LOG_NEGATIVES]);
  assert.deepEqual(value, [...LOGS.map(([, expected]) => expected), ...LOG_NEGATIVES]);
  assert.equal(redactions, 24);
  const result = redactValue({ note: `key ${AKIA}${chars(UPPER, 16)}`, text: "password=x is shown", url: "https://u:p@api.example.com/x?sig=abc&page=2" });
  assert.deepEqual(result.value, { note: `key ${M}`, text: "password=x is shown", url: `https://${M}@api.example.com/x?sig=${M}&page=2` });
});

// --- what the released version stored (B-216's secret-pair and the OD-17 rules, before B-250) ------------

/** The `secret-pair` pattern of the released version (src/analyzer/data/secret-patterns.json before B-250), as it was. */
const SECRET_PAIR = /(?<=\b[A-Za-z0-9_.-]*(?:password|passwd|pwd|secret|token|api_?key|private_?key)["']?\s*[=:]\s*["']?)[^\s"',;&]+/gi;
const RELEASED_URL_PARAM = /^(key|sig|signature|auth|authorization|credentials?|code)$/i;

/** The released `maskText`: a whole credential, else its log patterns (PEM, Bearer, Basic, JWT, then `secret-pair`). */
function releasedText(text) {
  if (secretValueKind(text) !== undefined || secretValueKind(text.trim()) !== undefined) return M;
  let value = text;
  for (const { regex } of [...secretTextPatterns("logs"), { regex: SECRET_PAIR }]) {
    regex.lastIndex = 0;
    value = value.replace(regex, M);
  }
  return value;
}

/** The released `maskUrl`: user info, secret-named query values, then releasedText. */
function releasedUrl(url) {
  const masked = url
    .replace(/^(\s*(?:[a-z][a-z0-9+.-]*:)?\/\/|\s*)([^/?#\\\s]*)@/i, (_all, start) => `${start}${M}@`)
    .replace(/([?&#;])([^=&#;\s]+)=([^&#;\s]*)/g, (all, sep, name, value) =>
      value && (isSecretFieldName(name) || RELEASED_URL_PARAM.test(name)) ? `${sep}${name}=${M}` : all,
    );
  return releasedText(masked);
}

/** `kb`'s rows as the released version stored them: each masked column by its rule then (every condition was free text). */
function releasedKnowledge(kb) {
  const stored = (rule, value) => {
    if (rule === "url") return releasedUrl(value);
    if (rule !== "trigger") return releasedText(value);
    const { table, condition } = JSON.parse(value);
    return JSON.stringify({ table, condition: releasedText(condition) });
  };
  const datasets = Object.fromEntries(
    Object.entries(kb.datasets).map(([file, rows]) => {
      const spec = DATASETS.find((d) => d.file === file);
      const rules = Object.entries(spec?.redact ?? {}).map(([field, rule]) => [spec.fields.indexOf(field), rule]);
      return [file, rows.map((row) => row.map((cell, i) => rules.reduce((value, [index, rule]) => (index === i ? stored(rule, value) : value), cell)))];
    }),
  );
  return { ...kb, datasets };
}

test("re-masking what the released version stored hides the compared value it left after the marker on `==`", () => {
  const S = secret(token(16));
  for (const [mode, original] of [
    ["text", `current.u_token == "${S}"`],
    ["text", `current.u_token === '${S}' && x`],
    ["text", `current.u_token=="${S}"`],
    ["text", `"u_token" == "${S}"`],
    ["query", `javascript:current.u_api_key == "${S}" ? "active=true" : "active=false"`],
    ["text", `password = '${S} and more'`],
  ]) {
    const stored = releasedText(original);
    const shown = maskText(stored, mode);
    assert.ok(!shown.includes(S), `${JSON.stringify(stored)} -> ${JSON.stringify(shown)}`);
    assert.equal(maskText(shown, mode), shown, "masking twice changes nothing");
  }
  assert.equal(releasedText(`current.u_token == "${S}"`), `current.u_token =${M} "${S}"`, "the released shape");
  assert.equal(maskText(`current.u_token =${M} "${S}" ? "a" : "b"`), `current.u_token =${M} "${M}" ? "a" : "b"`, "a compared value");
  // A word after the marker is an identifier: `previous.u_token` stays. Text that reads the same is masked the same at once.
  assert.equal(maskText(`current.u_token =${M} previous.u_token`), `current.u_token =${M} previous.u_token`);
  assert.equal(maskText(`token =${S} "${S}"`), `token =${M} "${M}"`);
});

// --- properties of the tokenizer -------------------------------------------------------------------

const NAMES = [
  "password",
  "u_password",
  "current.u_token",
  "api_key",
  "X-API-Key",
  "client_secret",
  "glide.smtp.password",
  "AccountKey",
  "u_api_key2",
  "access_token",
];
const OPERATORS = ["=", "==", "===", "!=", "!==", ":", " = ", " == ", " === ", " != ", " !== ", ": ", "\n= ", " =\r\n", ":\n  ", "\n==\n", "\t!=\n"];
/** Characters of an unquoted literal: anything but what ends one (white space, quotes, `,;&)]}<>|^`) or makes it code (`.`, `(`). */
const LITERAL = `${B62}_~+/=!#$%*-:[{@?`;

test("property: a masked literal is replaced whole, the marker never sits next to a part of it, and masking twice changes nothing", () => {
  const random = mulberry32(7);
  const one = (list) => list[Math.floor(random() * list.length)];
  const text = (alphabet, min, max) => Array.from({ length: min + Math.floor(random() * (max - min + 1)) }, () => one(alphabet)).join("");
  for (let n = 0; n < 1500; n++) {
    const quote = one(["", '"', "'"]);
    const name = one(NAMES);
    const shownName = quote && random() < 0.3 ? `${quote}${name}${quote}` : name;
    const literal = `Zq${text(quote ? `${LITERAL}.( ,;&^)]}<>|` : LITERAL, 6, 24)}`;
    const before = one(["", "x=1 ", "if (", '{"a": 1, ', "log: "]);
    const after = one(["", " && y", ", user: bob", ")", ";", " end", "\n next=2"]);
    const operator = one(OPERATORS);
    const input = `${before}${shownName}${operator}${quote}${literal}${quote}${after}`;
    const expected = `${before}${shownName}${operator}${quote}${M}${quote}${after}`;
    assert.equal(maskText(input), expected, JSON.stringify(input));
    // In a log line an unquoted value is data: it runs over `)` too.
    const logged = !quote && after === ")" ? expected.slice(0, -1) : expected;
    assert.equal(redactLogs([input]).value[0], logged, JSON.stringify(input));
    assert.equal(maskText(expected), expected);
  }
  // In an encoded query a value runs to its term's ^, and each @ or , part is masked on its own.
  for (let n = 0; n < 800; n++) {
    const parts = Array.from({ length: 1 + Math.floor(random() * 3) }, () => `Zq${text("ABCabc0123._~+/=!#$%* -", 4, 12)}`);
    const separators = parts.map(() => one(["@", ","]));
    const join = (values) => values.map((value, i) => (i ? separators[i] : "") + value).join("");
    const head = `${one(["", "active=true^", "^NQstate=1^"])}${one(["u_token", "u_api_key", "ORu_password", "u_ref.u_client_secret"])}${one(["=", "!=", "LIKE", "STARTSWITH", "NOT LIKE", "IN"])}`;
    const tail = one(["", "^state=1", "^ORpriority=2^EQ"]);
    const expected = `${head}${join(parts.map(() => M))}${tail}`;
    assert.equal(maskText(`${head}${join(parts)}${tail}`, "query"), expected);
    assert.equal(maskText(expected, "query"), expected);
  }
  // Names that only contain a secret word are not secrets: nothing changes.
  for (let n = 0; n < 800; n++) {
    const input = `${one(["short_description", "password_needs_reset", "token_type", "tokens", "u_keyword", "monkey", "primary_key", "secretary"])}${one(OPERATORS)}${one(["", '"'])}${text("abc012 ", 3, 10)}`;
    assert.equal(maskText(input), input, input);
    assert.equal(maskText(input, "query"), input, input);
  }
});

test("a megabyte of nested calls, of values that are code or of unclosed placeholders is read in one pass", () => {
  const fill = (unit) => unit.repeat(Math.ceil((1 << 20) / unit.length)).slice(0, 1 << 20);
  // Each call's arguments, and each call a value makes, are scanned for SCAN_MAX characters at most.
  for (const input of [fill("r.setBasicAuth(a("), fill("password=gs.x("), fill("current.u_token == previous.u_x("), fill("token = current.u_x + gs.a(")]) {
    assert.equal(maskText(input), input);
  }
  // An unclosed `${` is looked for once per URL, not once per path segment or parameter.
  for (const url of [`https://h/${fill("${/")}`, `https://h/?${fill("${&")}`]) {
    assert.equal(maskUrl(url), url);
    assert.equal(redactLogs([url]).value[0], url);
  }
});

// --- the masking version -----------------------------------------------------------------------

/**
 * The data of each masking version: a change to it must bump `version` in src/masking.json (and pin
 * the new hash here). Since version 4 the hash covers fieldNames too, which names secrets for the masking.
 */
const PINNED = { 6: "7a2076614c8301fd127f8afcb0f2397b36699a4e162680c25bd300666319b558" };

test("the masking data is pinned per masking version", () => {
  const read = (...parts) => JSON.parse(readFileSync(new URL(path.posix.join("../build", ...parts), import.meta.url), "utf8"));
  const { $comment: _comment, version, ...masking } = read("masking.json");
  const { values, text, fieldNames } = read("analyzer", "data", "secret-patterns.json");
  assert.equal(version, MASK_VERSION);
  const hash = createHash("sha256").update(JSON.stringify({ masking, values, text, fieldNames })).digest("hex");
  assert.equal(hash, PINNED[version], "masking data changed: bump version in src/masking.json, then pin the new hash here");
});

// --- the corpus through discover: storage, raw/, index.db, pages, kb views and kb grep ------------------

const id = (n) => n.toString(16).padStart(32, "c");
const MSG = id(1);
const MSG_2 = id(2);
const FLOW = id(3);
const BR = id(4);
const INFO = { instanceName: "dev1", build: "glide-test", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "" };
const field = (table, name, extra = []) => [table, name, name, "reference", "sys_user", "32", "0", "0", "1", "0", "global", ...extra];

/** An instance whose conditions, qualifiers, clauses and endpoints carry the planted secrets and the negatives. */
const PLANTED = plausible({
  info: INFO,
  warnings: [],
  datasets: {
    scopes: [["global", "global", "Global", "", "", "sys_scope", "", "1"]],
    tables: [
      ["t_task", "task", "Task", "", "global", "1"],
      ["t_inc", "incident", "Incident", "t_task", "global", "0"],
    ],
    fields: [
      field("task", "u_vendor", ["", "simple", "", `u_token=${secret(token(14))}^active=true^assigned_to=${SYS_ID}`, ""]),
      field("incident", "u_approver", ["", "advanced", `javascript:current.u_api_key == "${secret(token(18))}" ? "active=true" : "active=false"`, "", ""]),
      // The database view joins the tables (it is added to tables.tsv), so it gets a field too.
      ["u_incident_view", "inc_number", "Number", "string", "", "40", "0", "0", "1", "0", "global"],
    ],
    overrides: [["incident", "u_vendor", "task", "0", "", "0", "0", "0", "0", "1", `u_password=${secret(token(15))}^sys_id=${GUID}`]],
    business_rules: [
      [
        BR,
        "incident",
        "Guard",
        "before",
        "100",
        "1",
        "1",
        "1",
        "0",
        "0",
        "global",
        "1",
        `u_secret=${secret(token(13))}^u_checksum=${HASH}`,
        "2026-01-02 03:04:05",
      ],
    ],
    ui_actions: [
      [
        id(5),
        "incident",
        "Send",
        "send",
        "1",
        "0",
        "1",
        "0",
        "global",
        "1",
        `current.u_api_key != "${secret(token(17))}" && current.u_token==='${secret(token(15))}'`,
        "2026-01-02 03:04:05",
      ],
    ],
    flows: [[FLOW, "Order flow", "flow", "published", "1", "global", "system", "2026-01-02 03:04:05"]],
    flow_triggers: [[id(6), FLOW, "record_update", id(7), JSON.stringify({ table: "incident", condition: `u_token=${secret(token(16))}^ORsys_id=${GUID}` })]],
    rest_messages: [
      [MSG, "Chat", SLACK, "no_authentication", "global", "2026-01-02 03:04:05"],
      [
        MSG_2,
        "Vendor API",
        `https://svc:${secret(token(11))}@api.vendor.example.com:8443/v2/orders/${SYS_ID}?api_key=${secret(token(19))}&page=2`,
        "basic",
        "global",
        "2026-01-02 03:04:05",
      ],
    ],
    rest_functions: [
      [id(8), MSG_2, "get", "GET", "${base_url}/v1/items/${sys_id}?page=${page}"],
      [id(9), MSG_2, "notify", "POST", `https://discord.com/api/webhooks/${DISCORD[0]}/${DISCORD[1]}`],
      [id(10), MSG_2, "charge", "POST", `https://api.example.com/v1/${SK_LIVE}${secret(token(24))}/charges`],
      [id(11), MSG_2, "user", "GET", "https://api.example.com/users/jane.doe@example.com/profile"],
    ],
    db_views: [["v1", "u_incident_view", "Incident view", "global"]],
    db_view_tables: [["j1", "v1", "t_inc", "inc", "100", `inc_u_token='${secret(token(12))}'`, "0"]],
  },
});

/** The page answers of an instance holding `kb`'s rows. */
function instance(kb) {
  return fakeFetch(
    scriptsBackground((call) => {
      const script = call.body.get("script");
      if (script.includes("glide.sys.default.tz")) return scriptResult(kb.info)(call);
      const spec = DATASETS.find((d) => d.table === pageRequest(script).table);
      return scriptResult(keysetPage(kb.datasets[spec.file] ?? [], script))(call);
    }),
  ).fetchImpl;
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const leaks = (text) => SECRETS.filter((value) => text.includes(value));

test("planted secrets never reach a stored file (TSV, raw/, index.db, pages) or a kb output; the negatives stay whole", async () => {
  const env = testEnv();
  writeInstance(env, "dev");
  const discovered = await runCli(["discover", "-i", "dev"], { env, fetchImpl: instance(PLANTED) });
  assert.equal(discovered.exit, 0, discovered.stdout);
  const root = knowledgeDir("dev", dataDir(env));
  const build = currentBuild("dev", dataDir(env));
  assert.ok(readdirSync(path.join(build.dir, RAW_DIR)).includes("rest_messages.tsv"), "raw/ rows are kept");
  assert.equal(existsSync(path.join(build.dir, "index.db")), Boolean(sqliteStatus().sqlite), "index.db exists where node:sqlite does");
  assert.equal(JSON.parse(readFileSync(path.join(build.dir, "meta.json"), "utf8")).masking, MASK_VERSION);

  const kb = (...argv) => runCli(["kb", ...argv, "-i", "dev"], { env });
  const shown = [
    await kb("page", "integrations/index"),
    await kb("page", `integrations/outbound--${MSG}`),
    await kb("page", `integrations/outbound--${MSG_2}`),
    await kb("page", `flows/global/${FLOW}`),
    await kb("table", "incident"),
    await kb("table", "incident", "--all"),
    await kb("table", "u_incident_view"),
    await kb("field", "incident.u_vendor"),
    await kb("grep", ".", "--max", "1000"),
  ];
  for (const out of shown) {
    assert.equal(out.exit, 0, out.stdout);
    assert.deepEqual(leaks(out.stdout), [], out.stdout);
    assert.doesNotMatch(out.stdout, /built before the current masking/, "a current build gets no warning");
  }
  const [, chat, vendor, flow, card, all, view, fieldView, grep] = shown.map((out) => out.stdout);
  // The comparison's literal is masked; the ternary's branches after it stay.
  assert.ok(grep.includes(`javascript:current.u_api_key == "${M}" ? "active=true" : "active=false"`), grep);
  assert.match(chat, new RegExp(`endpoint https://hooks\\.slack\\.com/services/${escape(M)} · `));
  assert.ok(vendor.includes(`endpoint https://${M}@api.vendor.example.com:8443/v2/orders/${SYS_ID}?api_key=${M}&page=${M} · `), vendor);
  assert.ok(vendor.includes("${base_url}/v1/items/${sys_id}?page=${page}"), "placeholders stay");
  assert.ok(flow.includes(`condition: u_token=${M}^ORsys_id=${GUID}`), flow);
  for (const page of [card, all, fieldView]) assert.ok(page.includes(`u_password=${M}^sys_id=${GUID}`), page);
  assert.ok(view.includes(`inc_u_token='${M}'`), view);
  for (const kept of [`assigned_to=${SYS_ID}`, `^active=true`, `u_checksum=${HASH}`, `sys_id=${GUID}`, "${base_url}/v1/items/${sys_id}?page=${page}"]) {
    assert.ok(grep.includes(kept), kept);
  }

  // Everything stored, including the pages just rendered.
  for (const file of files(root)) assert.deepEqual(leaks(readFileSync(file, "latin1")), [], file);
  // index.db's FTS tables keep lower-cased, prefix-compressed words, which no byte scan finds: each planted word is looked up (OD-36).
  const { sqlite } = sqliteStatus();
  if (sqlite) {
    const db = new sqlite.DatabaseSync(path.join(build.dir, "index.db"));
    try {
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'find\\_%' ESCAPE '\\' AND sql LIKE '%fts5%'").all();
      assert.ok(tables.length > 0, "index.db has FTS tables");
      const words = [...new Set(SECRETS.flatMap((value) => value.toLowerCase().split(/[^a-z0-9]+/)))].filter((word) => word.length >= 6 && /\d/.test(word));
      for (const { name } of tables) {
        const find = db.prepare(`SELECT count(*) AS n FROM "${name}" WHERE "${name}" MATCH ?`);
        if (name === "find_tables") assert.ok(find.get('"incident"').n > 0, "the lookup finds a word that is there");
        for (const word of words) assert.equal(find.get(`"${word}"`).n, 0, `${name}: ${word}`);
      }
    } finally {
      db.close();
    }
  }
  assert.ok(
    files(pagesDir(build.dir)).some((file) => file.endsWith(".md")),
    "the pages were cached",
  );
});

// --- a build made before B-250 -------------------------------------------------------------------

/** Rewrites the current build as a version before B-250 left it: no masking version in meta.json or the page manifest. */
function predate(env) {
  const build = currentBuild("dev", dataDir(env));
  const file = path.join(build.dir, "meta.json");
  const { masking: _masking, ...meta } = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, `${JSON.stringify(meta, null, 2)}\n`);
  return build;
}

/**
 * Changes the content of the cached page whose id starts with `prefix`, with consistent hashes,
 * and drops the manifest's masking version, as an older version would have cached it.
 */
function forgeCachedPage(build, prefix, change) {
  const dir = pagesDir(build.dir);
  const manifest = JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8"));
  const id = Object.keys(manifest.pages).find((page) => page.startsWith(prefix));
  const file = path.join(dir, ...`${id}.md`.split("/"));
  const page = parsePage(readFileSync(file, "utf8"));
  const content = change(page.content);
  const hash = `sha1:${createHash("sha1").update(content, "utf8").digest("hex")}`;
  const text = readFileSync(file, "utf8").replace(page.content, content).replace(`content_hash: ${page.fields.content_hash}`, `content_hash: ${hash}`);
  writeFileSync(file, text);
  manifest.pages[id].content_hash = hash;
  delete manifest.masking;
  writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest));
}

for (const [stored, rows] of [
  ["unmasked, as before OD-17", PLANTED],
  ["as the released version masked it (OD-17, B-216's secret-pair)", releasedKnowledge(PLANTED)],
]) {
  test(`a build made before B-250, ${stored}, is masked again wherever kb shows it, its cached pages render again, and kb warns once`, async () => {
    const env = testEnv();
    writeInstance(env, "dev");
    // writeKnowledge stores rows as given.
    writeKnowledge("dev", "dev1.service-now.com", rows, 1, dataDir(env));
    const kb = (...argv) => runCli(["kb", ...argv, "-i", "dev"], { env });
    const outbound = `integrations/outbound--${MSG}`;
    assert.equal((await kb("page", outbound)).exit, 0);
    const build = predate(env);
    forgeCachedPage(build, "integrations/outbound--chat--", (content) => content.replace(`https://hooks.slack.com/services/${M}`, SLACK));

    const warning =
      /^\[ai4snow\] the knowledge of "dev" was built before the current masking of secrets \(version \d+\): kb masks its values again when it shows them, but its files may still hold secrets; rebuild it: ai-4-snow discover -i dev$/gm;
    for (const argv of [
      ["page", outbound],
      ["page", `integrations/outbound--${MSG_2}`],
      ["page", `flows/global/${FLOW}`],
      ["table", "incident"],
      ["table", "incident", "--all"],
      ["table", "u_incident_view"],
      ["table", "u_incident_view", "--all"],
      ["field", "incident.u_vendor"],
      ["grep", "token|secret|password|key|hooks|discord|example", "--max", "1000"],
    ]) {
      const out = await kb(...argv);
      assert.equal(out.exit, 0, out.stdout);
      assert.deepEqual(leaks(out.stdout), [], `${argv.join(" ")}: ${out.stdout}`);
      assert.equal(out.stdout.match(warning)?.length, 1, `${argv.join(" ")} warns once`);
    }
    assert.equal(readManifest(pagesDir(build.dir))?.masking, MASK_VERSION, "the cache was rendered again");
    const status = await kb("status");
    assert.equal(status.json.warnings.filter((w) => /built before the current masking/.test(w)).length, 1);
    // kb grep masks before it matches: a secret is no pattern to find.
    const probe = await kb("grep", escape(SECRETS[2]));
    assert.match(probe.stdout, /# grep .* — 0 hit\(s\)/);
  });
}
