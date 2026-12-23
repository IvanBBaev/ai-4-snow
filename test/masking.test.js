// Masking (src/mask/, B-250; OD-21 P9, the first part of masking v2; its second part is in mask-formats.test.js): the URL rule, the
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
import { MARKER, MASK_VERSION, maskColumn, maskLogLine, maskText, maskUrl } from "../build/mask/index.js";
import { namesSecret, parsesAsCode } from "../build/mask/broken.js";
import { maskAsVersion19, maskAsVersion25, readingsOf } from "../build/mask/text.js";
import { redactLogs, redactValue } from "../build/redact.js";
import { maskLine as maskJournalLine } from "../build/history.js";
import { sanitiseReason } from "../build/protocol.js";
import { DATASETS } from "../build/knowledge/extract.js";
import { sqliteStatus } from "../build/knowledge/index-db.js";
import { pagesDir, parsePage, readManifest } from "../build/knowledge/pages/core.js";
import { currentBuild, knowledgeDir, RAW_DIR, readTsv, STORED_RULES, writeKnowledge } from "../build/knowledge/store.js";
import { unescapeTsv } from "../build/knowledge/staging.js";
import { tokenizer } from "../vendor/acorn/acorn.mjs";
import { dataDir, runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "./support/fake-fetch.mjs";
import { keysetPage, pageRequest, plausible } from "./support/knowledge.mjs";

const M = MARKER;

/**
 * A condition whose reading as code leaves code that parses and names a secret is read as a log line too (FIX-144),
 * which masks more than FIX-002's reading, a value that is code after a secret's name too: there an exact expectation
 * is a bound, nothing it masks shows (each part of `actual` between markers lies in one of `expected`'s); elsewhere it
 * is exact.
 */
function assertCondition(actual, expected, input) {
  const { code } = readingsOf(input, "text");
  if (!(namesSecret(code) && parsesAsCode(code))) return assert.equal(actual, expected, JSON.stringify(input));
  const parts = (text) => text.split(/\[REDACTED:[a-z]+\]/);
  const kept = parts(expected);
  for (const part of parts(actual))
    assert.ok(
      kept.some((piece) => piece.includes(part)),
      `${JSON.stringify(input)}: ${actual} shows what ${expected} masks`,
    );
}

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
  // A webhook host's first segments go through the segment rules as any other: the segment after a secret-named one, a hook
  // segment.
  [
    "a secret-named segment among a webhook host's first segments",
    `\${protocol}://http-intake.logs.datadoghq.com/token/${secret(token(14))}`,
    `\${protocol}://http-intake.logs.datadoghq.com/token/${M}`,
  ],
  [
    "a hook segment after it",
    `https://http-intake.logs.datadoghq.eu/api_key/${secret(token(14))}/hooks/${secret(token(14))}`,
    `https://http-intake.logs.datadoghq.eu/api_key/${M}/${M}`,
  ],
];

// Negatives: nothing to mask.
const URL_NEGATIVES = [
  `https://acme.example.com/api/now/table/incident/${SYS_ID}`,
  `https://api.example.com/tenants/${GUID}/items`,
  "${base_url}/api/${version}/orders/${sys_id}?limit=${limit}&offset=#${anchor}",
  "https://api.example.com/v1/getAllActiveIncidentsByAssignmentGroup",
  "https://api.example.com/api/x_acme_work_order_management/v2/incident-management-endpoint",
  "https://api.example.com/oauth/token/refresh",
  "https://http-intake.logs.datadoghq.com/token/refresh",
  "https://api.example.com/orders/12345678901234567890",
  `https://registry.example.com/v2/blobs/sha256:${HASH}`,
  "https://[2001:db8::1]:8443/api/v1/items/",
  "https://api.example.com:8443/v2/orders/",
];

// [mode, input, expected]: conditions (an encoded query, or JavaScript and other free text).
const TEXTS = [
  ["text", `current.u_token == "${secret(token(20))}"`, `current.u_token == "${M}"`],
  ["text", `current.u_api_key != "${secret(token(20))}" && gs.hasRole("itil")`, `current.u_api_key != "${M}" && gs.hasRole("${M}")`],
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
    `var r = new sn_ws.RESTMessageV2(); r.setBasicAuth("${M}", "${M}"); r.setRequestHeader("X-API-Key", "${M}");`,
  ],
  [
    "text",
    `gr.addQuery('u_token', '=', '${secret(token(12))}'); gr.addQuery('u_client_secret', '${secret(token(12))}');`,
    `gr.addQuery('u_token', '${M}', '${M}'); gr.addQuery('u_client_secret', '${M}');`,
  ],
  ["text", `{"client_secret": "${secret(token(16))}", "user": "bob"}`, `{"client_secret": "${M}", "user": "${M}"}`],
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
  // FIX-241: a getter's key of a property name's shape stays; its default is masked.
  ["text", `current.u_token == gs.getProperty('x.token', '${secret(token(14))}')`, `current.u_token == gs.getProperty('x.token', '${M}')`],
  // FIX-147: a getter's key in a value compared with a secret-named operand is hidden too; it exposes nothing.
  ["text", "current.u_token != gs.getProperty('x_acme.token.name')", `current.u_token != gs.getProperty('${M}')`],
  [
    "text",
    `var pwd = gs.getProperty('x_acme.db.name', '${secret(token(14))}') || '${secret(token(14))}';`,
    `var pwd = gs.getProperty('${M}', '${M}') || '${M}';`,
  ],
  ["text", `token = '${secret("Zq7-part")}' + '${secret("Zq7-rest")}'`, `token = '${M}' + '${M}'`],
  ["text", `password = String(current.u_x || '${secret(token(14))}').trim()`, `password = ${M} || '${M}').trim()`],
  // A number is masked after every secret name (a PIN, an OTP); only a count after a bare `pass` stays (run logs).
  ["text", "password=123456", `password=${M}`],
  ["text", "pwd = 5", `pwd = ${M}`],
  ["text", "token: 482913", `token: ${M}`],
  ["text", "pin_token=4821", `pin_token=${M}`],
  ["text", "current.u_password == 123456", `current.u_password == ${M}`],
  // After a comparison the value ends before `?`, `||` and `??`; the branches of a ternary whose condition names a secret are read as the secret's value since FIX-207.
  ["text", `current.u_api_key == "${secret(token(18))}" ? "active=true" : "active=false"`, `current.u_api_key == "${M}" ? "${M}" : "${M}"`],
  [
    "query",
    `javascript:current.u_api_key == "${secret(token(18))}" ? "active=true" : "active=false"`,
    `javascript:current.u_api_key == "${M}" ? "${M}" : "${M}"`,
  ],
  ["text", `current.u_token == '${secret(token(14))}' ? gs.getMessage('Valid') : 'Invalid'`, `current.u_token == '${M}' ? gs.getMessage('${M}') : '${M}'`],
  ["text", `password = current.u_x ? '${secret(token(14))}' : '${secret(token(14))}'`, `password = current.u_x ? '${M}' : '${M}'`],
  // The rest of a value is read after a kept part too.
  ["text", `password = '' + '${secret(token(14))}'`, `password = '' + '${M}'`],
  ["text", `password = '\${pw}' + '${secret(token(14))}'`, `password = '\${pw}' + '${M}'`],
  ["text", `token = null || '${secret(token(14))}'`, `token = null || '${M}'`],
  ["text", `password = '${M}' + '${secret(token(14))}'`, `password = '${M}' + '${M}'`],
  // `,` after a quoted name is an operator in a call's arguments or a pair, not in a list of names.
  ["text", `var headers = [["X-API-Key","${secret(token(18))}"]];`, `var headers = [["X-API-Key","${M}"]];`],
  // Inside a call the joins belong to the compared value.
  ["text", `current.u_token == String(current.u_x || '${secret(token(14))}')`, `current.u_token == ${M} || '${M}')`],
  ["text", `foo(gr.u_token, current.u_token == '${secret(token(14))}')`, `foo(gr.u_token, current.u_token == '${M}')`],
  // A condition that parses and names a secret is read as a log line too (FIX-144): a value that is code after a secret's
  // name is masked as one, also another secret-named field compared (over-masking, accepted).
  ["text", "if (current.u_api_key == gr.u_old_api_key) answer = getToken();", `if (current.u_api_key == ${M} answer = getToken();`],
  ["text", "var token = parts[1];", `var token = ${M};`],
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
  ["text", "current.u_token != current.u_old"],
  ["query", "u_tokenSAMEAS[REDACTED:secret]^active=true"],
  // An index, a small number, a printed object, a type check.
  ["text", "token: [object GlideRecord]"],
  ["text", "current.u_token == current.u_old || '[REDACTED:secret]'"],
  ["text", 'var fields = ["password", "[REDACTED:secret]", "[REDACTED:secret]"];'],
  ["text", "typeof current.u_token == '[REDACTED:secret]'"],
];

// --- FIX-002: the shapes B-250 left (RETRO-18512b3, finding 3), as cases of the corpus above --------
// Their own generator, so that B-250's planted values stay as they were.

const fixRand = mulberry32(2002);
const fixChars = (alphabet, n) => Array.from({ length: n }, () => alphabet[Math.floor(fixRand() * alphabet.length)]).join("");
/** A key-like token, as token() builds one. */
const fixToken = (n = 14) => `Zq7${fixChars(B62, n - 3)}`;
/** A planted key-like token. */
const s = (n) => secret(fixToken(n));
/** A short value of lower-case letters only, which B-250 kept after a secret-named path segment as a word. */
const word = (n) => `zq${fixChars("abcdefghijklmnopqrstuvwxyz", n - 2)}`;
const PROTOCOL = "${protocol}";
/** Planted values in capitals, as an operator literal is written. */
const CAPITALS = [secret(fixChars("ABCDEFGHJKLMNPQRSTUVWXYZ", 9)), secret(fixChars("ABCDEFGHJKLMNPQRSTUVWXYZ", 7))];
/** A planted path segment that the high-entropy rule masks: base62 with three runs of digits. */
const entropic = () => secret(`Zq7${fixChars(B62, 5)}12${fixChars(B62, 5)}34${fixChars(B62, 5)}56`);

URLS.push(
  // The segment after a secret-named one, whatever its length.
  ["short value after /token/", `https://api.example.com/v1/token/${word(4)}/items`, `https://api.example.com/v1/token/${M}/items`],
  ["one letter after /key/", "https://api.example.com/key/q", `https://api.example.com/key/${M}`],
  [
    "after secret-named segments",
    `https://api.example.com/oauth/client_secret/${word(5)}/x-api-key/${word(3)}`,
    `https://api.example.com/oauth/client_secret/${M}/x-api-key/${M}`,
  ],
  // A `${…}` placeholder as the scheme: the user info goes, the host stays.
  [
    "${…} scheme",
    `${PROTOCOL}://svc:${s()}@api.example.com:8443/token/${word(6)}?page=2#${s()}`,
    `${PROTOCOL}://${M}@api.example.com:8443/token/${M}?page=${M}#${M}`,
  ],
  // A slash encoded as %2F separates segments too; after a secret-named segment a sys_id or a GUID is its value as well.
  ["%2F after a secret-named segment", `https://api.example.com/v1/token%2F${word(5)}/items`, `https://api.example.com/v1/token%2F${M}/items`],
  ["sys_id after a secret-named segment", `https://api.example.com/oauth_credential/${SYS_ID}`, `https://api.example.com/oauth_credential/${M}`],
  ["GUID after /keys/", `https://api.example.com/keys/${GUID}/versions`, `https://api.example.com/keys/${M}/versions`],
  // A %2F inside a value is part of it: the value after a secret-named segment, a name=value segment and a matrix value are
  // masked whole. %2F only shows a secret-named or a hook segment inside a segment; the rest of that segment is its value.
  ["%2F inside the value after /key/", `https://api.example.com/v1/key/${s(8)}%2F${s(8)}%2B${s(4)}%3D/items`, `https://api.example.com/v1/key/${M}/items`],
  ["%2F inside the value after /token/", `https://api.example.com/token/${s(8)}%2F${s(8)}`, `https://api.example.com/token/${M}`],
  ["%2F inside a name=value segment", `https://api.example.com/v1/sig=${s(6)}%2F${s(6)}%2B${s(4)}`, `https://api.example.com/v1/sig=${M}`],
  ["%2F inside a matrix value", `https://api.example.com/items;token=${s(4)}%2F${s(4)}`, `https://api.example.com/items;token=${M}`],
  ["a secret name behind %2F", `https://api.example.com/v1/abc%2Ftoken%2F${s(5)}%2F${s(5)}/items`, `https://api.example.com/v1/abc%2Ftoken%2F${M}/items`],
  ["a hook segment behind %2F", `https://api.example.com/hooks%2F${s()}/${s()}`, `https://api.example.com/hooks%2F${M}`],
  ["a secret name behind %2F in a name=value segment", `https://api.example.com/v1/sig=${s(4)}%2Ftoken%2F${s(5)}/x`, `https://api.example.com/v1/${M}/x`],
  // A webhook host's first segments stay unless the segment rule masks them, as it masks any other segment.
  ["a token as a webhook host's first segment", `https://hooks.slack.com/${entropic()}/B${s(10)}/${s()}`, `https://hooks.slack.com/${M}/${M}`],
  ["the same behind a ${…} scheme", `${PROTOCOL}://hooks.slack.com/${entropic()}/B${s(10)}/${s()}`, `${PROTOCOL}://hooks.slack.com/${M}/${M}`],
);
URL_NEGATIVES.push(
  "https://api.example.com/oauth/token/revoke",
  "https://api.example.com/v1/password/reset",
  "https://api.example.com/token/${token_id}/details",
  `${PROTOCOL}://api.example.com/api/now/table/incident/${SYS_ID}`,
  "https://api.example.com/tokens/list",
);
TEXTS.push(
  // Every operator of an encoded-query term, and every element of an IN list.
  [
    "query",
    `u_tokenSTARTSWITH${s()}^u_api_keyENDSWITH${s()}^ORu_password>=${s()}^NQu_client_secret<=${s()}^u_secretNOT LIKE${s()}^active=true`,
    `u_tokenSTARTSWITH${M}^u_api_keyENDSWITH${M}^ORu_password>=${M}^NQu_client_secret<=${M}^u_secretNOT LIKE${M}^active=true`,
  ],
  ["query", `u_tokenNOT IN${s()},${s()},${s()}^u_api_keyIN${s()}^state=1`, `u_tokenNOT IN${M},${M},${M}^u_api_keyIN${M}^state=1`],
  ["query", `u_token===${s()}^u_password!==${s()}^u_secret:${s()}^state=1`, `u_token=${M}^u_password!=${M}^u_secret:${M}^state=1`],
  // An encoded query inside text (a condition, a javascript: qualifier): its operator is glued to the field.
  [
    "text",
    `var gr = new GlideRecord('x_acme_vault'); gr.addEncodedQuery('u_tokenLIKE${s()}^ORu_api_keyIN${s()},${s()},${s()}^u_password>=${s()}^active=true');`,
    `var gr = new GlideRecord('${M}'); gr.addEncodedQuery('${M}');`,
  ],
  ["query", `javascript:'u_secretSTARTSWITH${s()}^NQu_tokenNOT IN${s()},${s()}'`, `javascript:'${M}'`],
  // SQL's operators in a join clause.
  [
    "text",
    `inc_u_token LIKE '${s()}%' AND inc_u_api_key NOT IN ('${s()}', '${s()}') AND inc_u_password >= '${s()}' AND inc_active = 1`,
    `inc_u_token LIKE '${M}' AND inc_u_api_key NOT IN ('${M}', '${M}') AND inc_u_password >= '${M}' AND inc_active = 1`,
  ],
  ["text", `inc_u_secret in ('${s()}','${s()}') and inc_u_token like '${s()}'`, `inc_u_secret in ('${M}','${M}') and inc_u_token like '${M}'`],
  [
    "text",
    `current.u_password >= '${s()}' || current.u_token < ${fixChars("123456789", 6)} || current.u_api_key > "${s()}"`,
    `current.u_password >= '${M}' || current.u_token < ${M} || current.u_api_key > "${M}"`,
  ],
  // A URL inside a condition, also with a `${…}` scheme or base; the segment after a secret-named one.
  [
    "text",
    `r.setEndpoint('${PROTOCOL}://svc:${s()}@api.example.com/v1/token/${secret(word(6))}/items?code=${s()}');`,
    `r.setEndpoint('${PROTOCOL}://${M}@api.example.com/v1/token/${M}/items?code=${M}');`,
  ],
  [
    "query",
    `u_endpoint=${PROTOCOL}://svc:${s()}@api.example.com/x^u_hook=\${base_url}/hooks/${s()}^active=true`,
    `u_endpoint=${PROTOCOL}://${M}@api.example.com/x^u_hook=\${base_url}/hooks/${M}^active=true`,
  ],
  [
    "text",
    `current.u_url == 'https://api.example.com/oauth/client_secret/${secret(word(7))}/x'`,
    `current.u_url == 'https://api.example.com/oauth/client_secret/${M}/x'`,
  ],
  // The literal first, or the secret behind a getter (also one with a default).
  ["text", `'${s()}' == current.u_token`, `'${M}' == current.u_token`],
  [
    "text",
    `if ("${s()}" !== current.getValue("u_api_key") && '${s()}' == gs.getProperty('x_acme.api_key')) answer = true;`,
    `if ("${M}" !== current.getValue("u_api_key") && '${M}' == gs.getProperty('x_acme.api_key')) answer = true;`,
  ],
  [
    "text",
    `current.getValue('u_token') == '${s()}' && gs.getProperty('x.api_key') == '${s()}'`,
    `current.getValue('u_token') == '${M}' && gs.getProperty('x.api_key') == '${M}'`,
  ],
  [
    "text",
    `gs.getProperty('x_acme.api_key', '') != '${s()}' && gs.getProperty('x_acme.secret', '${s()}') == '${s()}'`,
    `gs.getProperty('x_acme.api_key', '') != '${M}' && gs.getProperty('x_acme.secret', '${M}') == '${M}'`,
  ],
  [
    "text",
    `'${s()}' + '${s()}' === String(current.u_password) || ${fixChars("123456789", 6)} == current.u_password`,
    `'${M}' + '${M}' === String(current.u_password) || ${M} == current.u_password`,
  ],
  // In a string literal an encoded query's value runs to its term's ^ or the literal's end, whatever it holds (spaces,
  // `;&)]}<>|`, escaped quotes), each , or @ part masked; also through a literal joined by +.
  ["text", `gr.addEncodedQuery('u_api_keyIN${s()}, ${s()}');`, `gr.addEncodedQuery('${M}');`],
  ["query", `javascript:'u_tokenIN${s()}, ${s()}^active=true'`, `javascript:'${M}'`],
  ["text", `var q = 'u_passwordLIKE${s()} ${s()} ${s()}';`, `var q = '${M}';`],
  ["text", `gr.addEncodedQuery("u_tokenLIKE${s()};&)]}<>|${s()}^u_secretSTARTSWITH${s()}\\"${s()}\\' ${s()}^active=true");`, `gr.addEncodedQuery("${M}");`],
  ["text", `gr.addEncodedQuery("active=true^u_token=${s()} ${s()}^ORu_password!=${s()}, ${s()}");`, `gr.addEncodedQuery("${M}");`],
  ["text", `gr.addEncodedQuery('u_tokenLIKE' + '${s()} ${s()}^active=true');`, `gr.addEncodedQuery('${M}' + '${M}');`],
  ["query", `javascript:"u_token=" + "${s()}"`, `javascript:"${M}" + "${M}"`],
  // GlideRecord's own operators, and any operator in capitals before a third argument; alone, a literal in capitals is the value.
  [
    "text",
    `gr.addQuery('u_api_key', 'CONTAINS', '${s()}'); gr.addOrCondition('u_token', 'DOES NOT CONTAIN', '${s()}'); gr.addQuery('u_secret', 'MATCHES', '${s()}'); gr.addQuery('u_password', '${secret(fixChars("ABCDEFGHJKLMNPQRSTUVWXYZ", 10))}');`,
    `gr.addQuery('u_api_key', '${M}', '${M}'); gr.addOrCondition('u_token', '${M}', '${M}'); gr.addQuery('u_secret', '${M}', '${M}'); gr.addQuery('u_password', '${M}');`,
  ],
  // Outside a query builder's call a literal in capitals is a value; a later quoted argument of the call is masked too
  // (a display value, a description).
  [
    "text",
    `gs.setProperty('x_acme.api_key', '${CAPITALS[0]}', 'The vendor key'); g_form.setValue('u_password', '${CAPITALS[1]}', '${CAPITALS[1]}');`,
    `gs.setProperty('x_acme.api_key', '${M}', '${M}'); g_form.setValue('u_password', '${M}', '${M}');`,
  ],
  // A quote of the other kind inside a literal is text: it neither ends the literal nor moves the end of a later term's value.
  ["query", `javascript:'short_descriptionLIKE"urgent"^u_tokenLIKE${s(6)} ${s(6)}^active=true'`, `javascript:'${M}'`],
  ["text", `gr.addEncodedQuery("short_description=it's down^u_token=${s(6)};${s(6)}");`, `gr.addEncodedQuery("${M}");`],
  ["text", `gr.addEncodedQuery('u_passwordLIKE${s(5)}"${s(5)}^u_api_keyLIKE${s(5)};${s(7)}');`, `gr.addEncodedQuery('${M}');`],
  // The URLs with a %2F inside a value, in a condition. As in B-250, an unquoted value glued to `=` reads as the marker
  // the released masking left on `==`, but the quote after it ends the string the URL stands in, so `');` stays.
  [
    "text",
    `r.setEndpoint('https://api.example.com/v1/key/${s(8)}%2F${s(8)}%2B${s(4)}%3D/items');`,
    `r.setEndpoint('https://api.example.com/v1/key/${M}/items');`,
  ],
  ["text", `r.setEndpoint('https://api.example.com/token/${s(8)}%2F${s(8)}');`, `r.setEndpoint('https://api.example.com/token/${M}');`],
  ["text", `r.setEndpoint('https://api.example.com/v1/sig=${s(6)}%2F${s(6)}%2B${s(4)}');`, `r.setEndpoint('https://api.example.com/v1/sig=${M}');`],
  ["text", `r.setEndpoint('https://api.example.com/items;token=${s(4)}%2F${s(4)}');`, `r.setEndpoint('${M}');`],
  // A call's later arguments: every literal in them is masked, also one joined by `+`, whatever the value before them.
  [
    "text",
    `g_form.setValue('u_password', '${s()}', '${s()}' + '${s()}'); foo('client_secret', '${CAPITALS[0]}', '${s()}' + '${s()}');`,
    `g_form.setValue('u_password', '${M}', '${M}' + '${M}'); foo('client_secret', '${M}', '${M}' + '${M}');`,
  ],
  [
    "text",
    `g_form.setValue('u_password', x + '${s()}', '${s()}'); g_form.setValue('u_password', '${s()}' + x, '${s()}'); g_form.setValue('u_password', current.u_x, '${s()}');`,
    `g_form.setValue('u_password', ${M} + '${M}', '${M}'); g_form.setValue('u_password', '${M}' + x, '${M}'); g_form.setValue('u_password', current.u_x, '${M}');`,
  ],
  [
    "text",
    `g_form.setValue('u_password', '${s()}', label('x', '${s()}')); g_form.setValue('u_password', '${s()}', foo('client_secret', ${s()}));`,
    // Read as a log line too (FIX-144), the value after the secret's name runs to the `;`: the brackets go with it.
    `g_form.setValue('u_password', '${M}', label('${M}', '${M}')); g_form.setValue('u_password', '${M}', foo('client_secret', ${M};`,
  ],
  // A quote right before a term opens a literal, whatever the quotes before it were read as: a stray quote in a regular
  // expression or a comment (a backtick's literal goes on over line breaks); also before a term on another field.
  ["text", `if (/['"]/.test(x) && gr.addEncodedQuery('u_tokenLIKE${s(5)} ${s(5)}')) answer = true;`, `if (/['${M}'u_tokenLIKE${M}'${M}`],
  ["text", `if (/['"]/.test(x)) gr.addEncodedQuery('active=true^u_api_keyLIKE${s(5)} ${s(5)}');`, `if (/['${M}'active=true^u_api_keyLIKE${M}'${M}`],
  ["text", `// the \` key\nvar q = \`u_tokenLIKE${s(5)} ${s(5)}\`;`, `// the \` key\nvar q = \`${M}\`;`],
  // A condition's comments and regular expressions are skipped, so their quotes open no literal.
  [
    "text",
    `/* 'x */ gr.addEncodedQuery("u_tokenLIKE${s(5)}^short_description=it's down^u_api_keyIN${s(5)};${s(5)}"); '${s()}' == current.u_api_key`,
    `/* '${M}`,
  ],
  ["text", `if (/['"]/.test(x)) gr.addEncodedQuery("active=true^ORu_secretSTARTSWITH${s(5)} ${s(5)}"); current.u_token == '${s()}'`, `if (/['${M}`],
  // A quote glued to a term inside a literal of the other kind leaves the reading of the quotes as it is: that term's
  // value ends at its `^` or where the literal around it ends, so a later comparison's literal is masked.
  ["text", `gr.addEncodedQuery("q='u_tokenLIKE${s(5)} ${s(5)}'^u_api_keyLIKE${s(5)} ${s(5)}");`, `gr.addEncodedQuery("${M}");`],
  ["text", `var m = "see 'u_tokenLIKE${s(5)}'${s(5)} ${s(5)}"; current.u_token == '${s()}'`, `var m = "${M}"; current.u_token == '${M}'`],
  [
    "text",
    `gs.addInfoMessage("Run 'active=true first"); gr.addEncodedQuery("^u_passwordLIKE${s()}"); current.u_token == '${s()}'`,
    `gs.addInfoMessage("${M}"); gr.addEncodedQuery("${M}"); current.u_token == '${M}'`,
  ],
  [
    "query",
    `javascript:var m = "see 'state=1"; var q = "^u_api_keyLIKE${s()}"; current.u_token == '${s()}'`,
    `javascript:var m = "${M}"; var q = "${M}"; current.u_token == '${M}'`,
  ],
  // Outside a literal a term with a sign runs on over a `,` that no white space follows.
  ["text", `x = 1; u_token=${s(5)},${s(5)}^active=true`, `x = 1; u_token=${M}^active=true`],
  // Text whose structure the first pass breaks is masked again until it masks to itself: here the first pass takes the
  // backslash into the value, and the quote after it no longer reads as escaped.
  ["text", `token = ab\\'${s()}' == current.u_token`, `token = ${M}'${M}' == current.u_token`],
  // Where the quotes pair wrongly (a regular expression that the reading does not recognize, as after `)`), a value that
  // holds a quote of the other kind is masked to its end, and reading goes on from that quote: the literal of a
  // comparison the value ran over is masked.
  ["text", `if (ok) /['"]/.test(s) && gr.addEncodedQuery("state=1^u_tokenLIKE${s()}"); if (current.u_token == '${s()}') y = 1;`, `if (ok) /['${M}'${M}'${M}`],
  ["text", `Can't sync: user 'bob set "^u_passwordLIKE${s()}" then token == '${s()}'`, `Can't sync: user '${M}'${M}'`],
  // A `/` after `++` or `--` divides: no regular expression starts there.
  [
    "text",
    `n = a++ / 2; if (/['"]/.test(x)) y = 1; gr.addEncodedQuery("state=1^u_tokenLIKE${s()}"); if (current.u_token == '${s()}') y = 2;`,
    `n = a++ / 2; if (/['${M}`,
  ],
  // In a comment a term after `^` is read as one in a literal is, and no value runs past the comment's end.
  ["text", `// gr.addEncodedQuery("active=true^u_tokenLIKE${s(5)} ${s(5)}^state=1");`, `// gr.addEncodedQuery("${M}");`],
  ["text", `/* gr.addEncodedQuery('active=true^u_passwordIN${s(5)}&${s(5)},${s(5)} ${s(5)}'); */`, `/* gr.addEncodedQuery('${M}'); */`],
  [
    "text",
    `/* 'u_tokenLIKE${s()} */ if (current.u_token == '${s()}') y = 1; /* a^u_api_keyLIKE${s()} */ x = '${s()}' == current.u_api_key;`,
    `/* '${M}'${M}'${M}'${M}'${M}`,
  ],
  // A quote at a value's start that would end the value empty opens it instead: where the reading ends values at a quote
  // of either kind (a comment) and it is not the quote glued before the term, or where a value character follows it.
  // Text that parses and names a secret is read as a log line too (FIX-144), which takes the value's quotes with it.
  ["text", `// gr.addEncodedQuery("active=true^u_password='${s()}'");`, `// gr.addEncodedQuery("${M}");`],
  ["text", `// filter: active=true^u_token='${s()}'`, `// filter: active=true^u_token='${M}'`],
  ["text", `/* "active=true^u_password='${s()}'^state=1" */`, `/* "${M}" */`],
  ["text", `// x "u_token='${s()}'"`, `// x "${M}"`],
  ["text", `query: u_tokenLIKE'${s()}' or u_api_keyIN'${s()}', '${s()}'`, `query: u_tokenLIKE'${M}' or u_api_keyIN'${M}', '${M}'`],
  // A value glued to the secret-named name after it took that name, and a marker may stand for such a value (the URL is
  // masked first): the value compared with or assigned to the name is masked, as is a quoted name read as a value's.
  [
    "text",
    `${PROTOCOL}://h.example.com/key/${s()}current.u_token == '${s()}' && https://h.example.com/key/${s()}current.u_token != '${s()}'`,
    `${PROTOCOL}://h.example.com/key/${M} == '${M}' && https://h.example.com/key/${M} != '${M}'`,
  ],
  ["text", `current.u_token LIKE "client_secret": "${s()}"`, `current.u_token LIKE "${M}": "${M}"`],
  ["text", `u_tokenLIKE'${s()}',"client_secret": "${s()}"`, `u_tokenLIKE'${M}',"${M}": "${M}"`],
  // A `:` or `(` that ends a URL is read after it: an operator, or the start of a call.
  [
    "text",
    `${PROTOCOL}://h.example.com/key/${s()}password: '${s()}'; x = ${PROTOCOL}://h.example.com/v1/key/${s()}g_form.setValue('u_password', '${s()}', '${s()}')`,
    `${PROTOCOL}://h.example.com/key/${M}: '${M}'; x = ${PROTOCOL}://h.example.com/v1/key/${M}('u_password', '${M}', '${M}')`,
  ],
  // In an encoded query too, a URL's marker that took a secret-named name reads as that name.
  [
    "query",
    `${PROTOCOL}://h.example.com/key/${s()}token == '${s()}'^active=true^u_endpoint=${PROTOCOL}://h.example.com/key/${s()}password: ${s()}`,
    `${PROTOCOL}://h.example.com/key/${M} == '${M}'^active=true^u_endpoint=${PROTOCOL}://h.example.com/key/${M}: ${M}`,
  ],
  // Broken text, pieces glued with no separator: a compared operand that is code is read on from its start after a
  // marker, so a call glued into it is read; a URL that took a name and its `=` gives its marker that operator; a term's
  // value in a string that holds a secret-named name and an operator is read on from that name.
  [
    "text",
    `https://h.example.com/key/${s()} == current.u_tokengr.addQuery('u_password', ${s()})`,
    `https://h.example.com/key/${M} == current.u_tokengr.addQuery('${M}', ${M})`,
  ],
  ["text", `${PROTOCOL}://h.example.com/key/${s()}u_token='${s()}'`, `${PROTOCOL}://h.example.com/key/${M}'${M}'`],
  ["query", `${PROTOCOL}://h.example.com/key/${s()}u_token='${s()}'^active=true`, `${PROTOCOL}://h.example.com/key/${M}'${M}'^active=true`],
  ["text", `'u_tokenLIKEtoken == '${s()}'; "u_token=current.u_password != "${s()}"`, `'${M}'${M}'${M}`],
  // A URL that took a call's name: its arguments are read, not chained; a term with a word operator that ends a string's
  // term value, whose own quoted value the string's "closing" quote opens.
  [
    "text",
    `https://api.example.com/token/${s()}/itemsu_token=${s()}gr.addEncodedQuery("u_api_keyIN${s()},${s()}")`,
    `https://api.example.com/token/${M}/itemsu_token=${M}("${M}")`,
  ],
  ["text", `user 'bob setcurrent.u_password != "${s()}"u_token=u_tokenLIKE'${s()}'`, `user '${M}'${M}'`],
  // A URL whose last part holds a secret-named name and its operator, any of them: its marker reads as the name with the
  // operator taken, and the value after it is masked; where the URL took the value's start too, a literal glued to the
  // marker is, and in an encoded query the rest of the term.
  [
    "text",
    `${PROTOCOL}://h.example.com/token/${s()}password=='${s()}' && ${PROTOCOL}://h.example.com/token/${s()}password!="${s()}"`,
    `${PROTOCOL}://h.example.com/token/${M}'${M}' && ${PROTOCOL}://h.example.com/token/${M}"${M}"`,
  ],
  [
    "text",
    `${PROTOCOL}://h.example.com/token/${s()}password==="${s()}" || ${PROTOCOL}://h.example.com/key/${s()}u_token!=='${s()}'`,
    `${PROTOCOL}://h.example.com/token/${M}"${M}" || ${PROTOCOL}://h.example.com/key/${M}'${M}'`,
  ],
  ["text", `${PROTOCOL}://h.example.com/token/${s()}u_token=${s()}'${s()}'`, `${PROTOCOL}://h.example.com/token/${M}'${M}'`],
  ["text", `${PROTOCOL}://h.example.com/token/${s()}u_tokenLIKE'${s()}'`, `${PROTOCOL}://h.example.com/token/${M}'${M}'`],
  ["query", `u_note=${PROTOCOL}://h.example.com/key/${s()}u_token=${s()} ${s()}^state=1`, `u_note=${PROTOCOL}://h.example.com/key/${M}${M}^state=1`],
  ["query", `u_note=${PROTOCOL}://h.example.com/key/${s()}u_token=,"${s()}""${s()}"^state=1`, `u_note=${PROTOCOL}://h.example.com/key/${M}^state=1`],
  // Base64 padding is no operator: the rest of the term after such a URL stays.
  ["query", `u_note=https://h.example.com/x?sig=${s()}= b^state=1`, `u_note=https://h.example.com/x?sig=${M} b^state=1`],
  // After a quote glued to a term: a quote of another kind at the value's start opens a literal of its own, a "closing"
  // quote that a word follows opens a literal glued to the value, and `==` compares.
  ["text", `user 'bobpassword=\`'${s()}',`, `user '${M}`],
  ["text", `user 'bobu_token=u_note='${s()}'`, `user '${M}'${M}'`],
  ["text", `active=true^user 'bob\`u_token=active=true'${s()}'`, `active=true^user '${M}'${M}'`],
  ["text", `user 'bobpassword=='${s()}''`, `user '${M}'${M}''`],
  ["text", `^u_note="password=="${s()}"// `, `^u_note="${M}"${M}"${M}`],
  // A value that took a call's start (its "closing" quote opens the call's first argument) is read on at the call's name.
  ["text", `password=='r.setBasicAuth('u', '${s()}')`, `password=='${M}'u'${M}'${M}'${M}`],
  ["text", `x = 'u_tokenLIKEg_form.setValue('u_password', '${s()}', '${s()}')`, `x = '${M}'${M}'${M}'${M}'${M}'${M}'${M}`],
  // A quote right after a marker that ends the string the marker stands in, with no letter, digit, `_` or `$` after it,
  // is that string's end: no literal glued to a URL that took a secret-named parameter, and no value the released masking
  // left; the next literal is read as such, as a condition, a `javascript:` qualifier, across a line break, in a comment.
  [
    "text",
    `current.u_url == 'https://api.example.com/x?api_key=${s()}&format=json' && current.u_token == '${s()}'`,
    `current.u_url == '${M}' && current.u_token == '${M}'`,
  ],
  [
    "text",
    `current.u_url == 'https://api.example.com/x?api_key=${s()}&format=json'\n&& current.u_token == '${s()}'`,
    `current.u_url == '${M}'\n&& current.u_token == '${M}'`,
  ],
  [
    "query",
    `javascript:current.u_url == 'https://api.example.com/x?token=${s()}&limit=10' && current.u_token == '${s()}'`,
    `javascript:current.u_url == '${M}' && current.u_token == '${M}'`,
  ],
  [
    "text",
    `r.setEndpoint("https://api.example.com/key/${s(6)}u_token=${s(6)}"); current.u_token = "${s()}";`,
    `r.setEndpoint("${M}"); current.u_token = "${M}";`,
  ],
  ["text", `r.setEndpoint("https://api.example.com/key/${s(6)}u_token="); current.u_token = "${s()}";`, `r.setEndpoint("${M}"); current.u_token = "${M}";`],
  [
    "text",
    `r.setEndpoint('https://login.example.com/oauth?client_secret=${s()}&grant_type=client_credentials'); r.setBasicAuth('svc', '${s()}');`,
    `r.setEndpoint('${M}'); r.setBasicAuth('${M}', '${M}');`,
  ],
  ["text", `x = "https://api.example.com/x?password=${s()}#top"; current.u_token = "${s()}"`, `x = "${M}"; current.u_token = "${M}"`],
  ["text", `x = "https://api.example.com/x;token=${s()}?x=1"; current.u_token = "${s()}"`, `x = "${M}"; current.u_token = "${M}"`],
  ["text", `var u = 'https://api.example.com/x?token=${s()}'; current.u_password = '${s()}';`, `var u = '${M}'; current.u_password = '${M}';`],
  [
    "text",
    `current.u_url == 'https://api.example.com/x?api_key=${s()}' && current.u_token == '${s()}'`,
    `current.u_url == '${M}' && current.u_token == '${M}'`,
  ],
  [
    "query",
    `javascript:var u = 'https://api.example.com/x?token=${s()}';\ncurrent.u_password = '${s()}';`,
    `javascript:var u = '${M}';\ncurrent.u_password = '${M}';`,
  ],
  ["text", `// r.setEndpoint('https://api.example.com/x?api_key=${s()}'); current.u_token = '${s()}';`, `// r.setEndpoint('${M}'); current.u_token = '${M}';`],
  // In a comment the reading skips, a quote after a marker ends a string only where it closes one that the comment's own
  // quotes open: what the released masking left there is masked, also when it starts with a space or a sign.
  ["text", `// if (current.u_token =${M} ' ${s()}') x = 1;`, `// if (current.u_token =${M} '${M}') x = 1;`],
  ["text", `/* current.u_token =${M} "-${s()}" */`, `/* current.u_token =${M} "${M}" */`],
  ["text", `// current.u_token=${M}' ${s()}'`, `// current.u_token=${M}'${M}'`],
  ["text", `// ${M} == ' ${s()}'`, `// ${M} == '${M}'`],
  ["text", `/* x = "https://api.example.com/key/${s(6)}u_token=${s(6)}"; current.u_token = "${s()}"; */`, `/* x = "${M}"; current.u_token = "${M}"; */`],
  // A string that ends in a secret name and its operator: the value is what the string is joined to, its literals masked
  // and its code kept, and the next literal is read as such, also after a URL's marker that took the name.
  ["text", `var u = 'https://api.example.com/x?token=' + '${s()}';`, `var u = '${M}' + '${M}';`],
  ["text", `r.setEndpoint('https://api.example.com/x?api_key=' + key); current.u_token == '${s()}'`, `r.setEndpoint('${M}' + key); current.u_token == '${M}'`],
  ["text", `gs.info("API token: " + token);\nvar x = 1;\nvar password = "${s()}";`, `gs.info("${M}" + token);\nvar x = 1;\nvar password = "${M}";`],
  ["text", `var u = "https://api.example.com/key/${s(6)}u_token=" + "${s()}";`, `var u = "${M}" + "${M}";`],
  ["query", `javascript:var u = 'https://api.example.com/x?token=' + '${s()}';`, `javascript:var u = '${M}' + '${M}';`],
  // What it is joined to after `+=`, `.concat(` or `,` too, also where the string is a term's (`'client_secret='`), and up
  // to the text's end; the code joined to it stays.
  ["text", `var u = 'https://api.example.com/x?api_key='.concat("${s()}");`, `var u = '${M}'.concat("${M}");`],
  [
    "text",
    `gs.info('API token: ', "${s()}");
var x = 1;`,
    `gs.info('${M}', "${M}");
var x = 1;`,
  ],
  ["text", `u = 'client_secret=' += "${s()}";`, `u = '${M}' += "${M}";`],
  ["text", `gs.info('client_secret=', token, "${s()}");`, `gs.info('${M}', token, "${M}");`],
  // An object's key after a label that ends in a secret name is a name: its value is masked, the key stays.
  ["text", `var body = {"label": "Password:", "password": "${s()}"};`, `var body = {"label": "${M}", "password": "${M}"};`],
  ["query", `javascript:'https://api.example.com/x?api_key=' + key + '&f=' + "${s()}"`, `javascript:'${M}' + key + '${M}' + "${M}"`],
  // What the released masking left after its marker on `==` is still masked as a compared value (and `token = ab\'…'`,
  // above, still masks on its second pass).
  ["text", `u_token=${M}"${s()}"`, `u_token=${M}"${M}"`],
  ["text", `current.u_token =${M} '${s()}'`, `current.u_token =${M} '${M}'`],
  // Text that a third pass still changes becomes one marker; two passes mask the shorter one.
  ["text", `u_token=' 'u_token=' 'u_token='${s()}`, `u_token='${M}'u_token='${M}'u_token='${M}`],
  ["text", `u_token=' 'u_token=' 'u_token=' 'u_token='${s()}`, M],
);
TEXT_NEGATIVES.push(
  // A URL that ends in a `=` of base64 padding names nothing, nor does one that takes a value whose name is no secret.
  ["text", "https://h.example.com/x/dG9rZW4= == 'b'"],
  ["text", "https://h.example.com/x/dG9rZW4=='b'"],
  ["query", "u_note=https://h.example.com/x/abc= b^state=1"],
  ["text", "// q('[REDACTED:secret]' + prefix + '[REDACTED:secret]')"],
  ["text", "gr.addEncodedQuery('[REDACTED:secret]' + prefix + '[REDACTED:secret]')"],
  ["text", "'[REDACTED:secret]' === typeof current.u_token"],
  ["text", "gr.addEncodedQuery('[REDACTED:secret]')"],
  ["query", `sys_idIN${SYS_ID},${GUID}^u_token_typeINa,b^u_tokensLIKEx^u_tokenLIKE\${token}`],
  ["text", "var url = '${base_url}/api/now/table/incident/' + current.sys_id + '?sysparm_fields=number';"],
  ["text", "current.u_token_count > 3 && the token in use"],
);
/** [input, expected]: run log lines with the same shapes. */
const FIX_LOGS = [
  [`query: u_tokenLIKE${s()}^ORu_api_keyIN${s()},${s()}^active=true`, `query: u_tokenLIKE${M}^ORu_api_keyIN${M},${M}^active=true`],
  [`compare '${s()}' == current.u_token`, `compare '${M}' == current.u_token`],
  [`token >= ${s()} and pin_token < ${fixChars("123456789", 6)}`, `token >= ${M} and pin_token < ${M}`],
  [`posted to ${PROTOCOL}://svc:${s()}@api.example.com/token/${secret(word(5))}/x ok`, `posted to ${PROTOCOL}://${M}@api.example.com/token/${M}/x ok`],
  // Outside a string literal a list's elements go on after a comma and its spaces; the value still ends at white space.
  [`query: u_tokenIN${s()}, ${s()} and more`, `query: u_tokenIN${M}, ${M} and more`],
  // A %2F inside a value is part of it.
  [`posted to https://api.example.com/v1/key/${s(8)}%2F${s(8)}%2B${s(4)}%3D/items ok`, `posted to https://api.example.com/v1/key/${M}/items ok`],
  [`posted to https://api.example.com/token/${s(8)}%2F${s(8)} ok`, `posted to https://api.example.com/token/${M} ok`],
  [`posted to https://api.example.com/v1/sig=${s(6)}%2F${s(6)}%2B${s(4)} ok`, `posted to https://api.example.com/v1/sig=${M} ok`],
  [`posted to https://api.example.com/items;token=${s(4)}%2F${s(4)} ok`, `posted to https://api.example.com/items;token=${M} ok`],
  // Outside a literal a term with a sign runs on over a `,` that no white space follows; one that white space follows ends it.
  [`query: u_token=${s(5)},${s(5)} done`, `query: u_token=${M} done`],
  [`password=${s()}, user: bob`, `password=${M}, user: bob`],
  // A quote glued to a term inside a literal of the other kind ends only that term's value; a later comparison's literal is masked.
  [
    `gs.addInfoMessage("Run 'active=true first"); gr.addEncodedQuery("^u_passwordLIKE${s()}"); current.u_token == '${s()}'`,
    `gs.addInfoMessage("${M}"); gr.addEncodedQuery("${M}"); current.u_token == '${M}'`,
  ],
  // A prose apostrophe or a comment's quote (a log line's comments are not skipped) pairs the quotes wrongly: a value that
  // holds a quote of the other kind is masked to its end, and reading goes on from that quote.
  [`Can't sync: user 'bob set "^u_passwordLIKE${s()}" then token == '${s()}'`, `Can't sync: user '${M}'${M}'`],
  [`/* 'x */ z = 1; gr.addEncodedQuery("^u_passwordLIKE${s()}"); current.u_token == '${s()}'`, `/* '${M}'${M}'`],
  // A quote at a value's start that a value character follows opens the value, also where a prose quote made the reading
  // think a literal of that kind open.
  [`user 'bob active=true^u_token='${s()}' ok`, `user '${M}'${M}'${M}`],
  // A value glued to the secret-named name after it: the value compared with or assigned to the name is masked.
  [`query: u_tokenLIKE${s()}token == '${s()}' and u_tokenLIKE${s()}password: '${s()}'`, `query: u_tokenLIKE${M}'${M}' and u_tokenLIKE${M}'${M}'`],
  [`u_token=${s()}token == '${s()}' and password=${s()},btoken: '${s()}'`, `u_token=${M} == '${M}' and password=${M} '${M}'`],
  // A URL's marker that took a secret-named name takes the value its operator gives it, quoted or not.
  [`${PROTOCOL}://h.example.com/key/${s()}password = ${s()}`, `${PROTOCOL}://h.example.com/key/${M} = ${M}`],
  // Among a webhook host's first segments, the segment after a secret-named one.
  [`posted to ${PROTOCOL}://http-intake.logs.datadoghq.com/token/${s()} ok`, `posted to ${PROTOCOL}://http-intake.logs.datadoghq.com/token/${M} ok`],
  // Broken text: a call glued into a compared operand after a marker, and a URL that took a name and its `=`.
  [`token=${M} == r.setBasicAuth('u', '${s()}')`, `token=${M} == ${M}'${M}', '${M}')`],
  [`${PROTOCOL}://h.example.com/key/${s()}u_token='${s()}' ok`, `${PROTOCOL}://h.example.com/key/${M}'${M}' ok`],
  // A URL that took a secret-named name and any operator, or the value's start too; a quote glued to a term.
  [`posted ${PROTOCOL}://h.example.com/token/${s()}password!="${s()}" ok`, `posted ${PROTOCOL}://h.example.com/token/${M}"${M}" ok`],
  [`${PROTOCOL}://h.example.com/token/${s()}u_token=${s()}'${s()}' ok`, `${PROTOCOL}://h.example.com/token/${M}'${M}' ok`],
  [`user 'bobpassword=\`'${s()}',`, `user '${M}`],
  // A string that ends in a secret name and its operator, where what follows reads as code that joins it to something or
  // ends a statement or a call that more code follows: what it is joined to (after `+`, `+=`, `.concat(` or `,`), and the
  // literal after it. A log line's comments and prose are read as text, so where a stray quote before misleads the
  // reading of its quotes, a value of prose stays a value, also one that starts with a sign or a stop; for a URL's
  // marker only the quote right before the URL tells its string's end, and a compared literal is read.
  [`var u = 'https://api.example.com/x?token=' + '${s()}';`, `var u = '${M}' + '${M}';`],
  [`gs.info("API token: " + token); var password = "${s()}";`, `gs.info("${M}" + token); var password = "${M}";`],
  [`r.setEndpoint('https://api.example.com/x?api_key='+key); var password = '${s()}';`, `r.setEndpoint('${M}'+key); var password = '${M}';`],
  [`fix: u = 'client_secret=' += "${s()}"`, `fix: u = '${M}' += "${M}"`],
  [`gs.info('API token: ' + token); u = "password: ", "${s()}")`, `gs.info('${M}' + token); u = "${M}", "${M}")`],
  [`note: "x token = "+${s()}=" ok`, `note: "${M}"${M}"${M}`],
  [`said "z api_key = ";${s()}+" done`, `said "${M}"${M}"${M}`],
  [`a, 'b access_token: ' ${s()}/' ok`, `a, '${M}'${M}'${M}`],
  // A `,` or `;` that more of a value follows starts it, unless a field of its own follows (below, as negatives).
  [`fix r.setEndpoint('client_secret='; apiKey=,${s()} then`, `fix r.setEndpoint('${M}'; apiKey=${M} then`],
  [`auth: token=;${s()} user=admin`, `auth: token=${M} user=admin`],
  // A comment after a statement's end is skipped, so the statement after it is read as code: its literal is masked.
  [`gs.info("API token: " + t); /* note */ var password = "${s()}";`, `gs.info("${M}" + t); /* note */ var password = "${M}";`],
  [`gs.info("API token: " + t); // log it\nvar password = "${s()}";`, `gs.info("${M}" + t); // log it\nvar password = "${M}";`],
  // An object's key after a label that ends in a secret name is a name, its value masked; a literal after a `,` that a
  // `:` follows but that is no secret name is a later argument's value.
  [`{"error":"Invalid client_secret:","client_secret":"${s()}"}`, `{"error":"${M}","client_secret":"${M}"}`],
  [`"API token: ", "${s()}": rejected`, `"${M}", "${M}": rejected`],
  [`note: the \` key; x = "https://api.example.com/key/${s(6)}u_token=${s(6)}"; current.u_token = "${s()}";`, `note: the \`${M}`],
  [`/* 'x */ y = 1 // ${M} == '/${s()}'`, `/* 'x */ y = 1 // ${M} == '${M}'`],
  [`/* 'x */ y = 1; // ${M} == '+${s()}'`, `/* 'x */ y = 1; // ${M} == '${M}'`],
  // A `:` after a masked URL is prose there: what follows it stays.
  [`failed to reach https://api.example.com/oauth/token/${s()}: timeout`, `failed to reach https://api.example.com/oauth/token/${M}: timeout`],
];
const FIX_LOG_NEGATIVES = [
  "Tests pass: 5 > 3",
  "x_acme.token.count >= 3",
  "<token>expired</token>",
  // An empty secret field in a list of fields leaves the next fields as they are.
  "auth: token=,user=admin,status=401 elapsed=35ms",
  "password=;user=bob;code=401",
];

/**
 * URLs, with what B-250 (masking version 6, before FIX-002) made of each as an endpoint and in a log line, recorded from
 * its maskUrl and redactLogs: FIX-002 may mask more of a URL, never less. The one exception is by design: behind a `${…}`
 * scheme the host shows (the fourth item), where B-250 masked it with the user info as an e-mail address.
 */
const B250_URLS = [
  [
    "https://api.example.com/v1/key/Zq7Ab12%2FZq7Cd34%2BZq7Ef%3D/items",
    `https://api.example.com/v1/key/${M}/items`,
    `posted to https://api.example.com/v1/key/${M}/items ok`,
  ],
  ["https://api.example.com/token/Zq7Part1%2FZq7Part2", `https://api.example.com/token/${M}`, `posted to https://api.example.com/token/${M} ok`],
  ["https://api.example.com/v1/sig=Zq7Ab12%2FZq7Cd34%2BZq7", `https://api.example.com/v1/sig=${M}`, `posted to https://api.example.com/v1/sig=${M} ok`],
  ["https://api.example.com/items;token=Zq7ab%2FZq7cd", `https://api.example.com/items;token=${M}`, `posted to https://api.example.com/items;token=${M} ok`],
  [
    "https://api.example.com/v1/items;jsessionid=Zq7ab%2FZq7cd;x=1/list",
    `https://api.example.com/v1/items;jsessionid=${M};x=${M}/list`,
    "posted to https://api.example.com/v1/items;jsessionid=Zq7ab%2FZq7cd;x=1/list ok",
  ],
  [
    "https://api.example.com/v1/sig=Zq7a%2FZq7b/token=Zq7c%2FZq7d",
    `https://api.example.com/v1/sig=${M}/token=${M}`,
    `posted to https://api.example.com/v1/sig=${M}/token=${M} ok`,
  ],
  [
    "https://api.example.com/v1/token=Zq7a;secret=Zq7b%2Fc/x",
    `https://api.example.com/v1/token=${M};secret=${M}/x`,
    `posted to https://api.example.com/v1/token=${M};secret=${M}/x ok`,
  ],
  [
    "https://api.example.com/v1/sig=Zq7a%2Fb?sig=Zq7c%2Fd&page=2",
    `https://api.example.com/v1/sig=${M}?sig=${M}&page=${M}`,
    `posted to https://api.example.com/v1/sig=${M}?sig=${M}&page=2 ok`,
  ],
  [
    "https://api.example.com/v1/token/Zq7a%2Fb%2Fc/token/Zq7d",
    `https://api.example.com/v1/token/${M}/token/${M}`,
    `posted to https://api.example.com/v1/token/${M}/token/${M} ok`,
  ],
  [
    "https://svc:Zq7pw@api.example.com:8443/v2/token/Zq7short/x?api_key=Zq7k&page=2#Zq7frag",
    `https://${M}@api.example.com:8443/v2/token/${M}/x?api_key=${M}&page=${M}#${M}`,
    `posted to https://${M}@api.example.com:8443/v2/token/${M}/x?api_key=${M}&page=2#Zq7frag ok`,
  ],
  // A secret name behind %2F in a segment that B-250 masked a part of: the whole segment is masked.
  ["https://api.example.com/v1/sig=Zq7a%2Ftoken%2FZq7b/x", `https://api.example.com/v1/sig=${M}/x`, `posted to https://api.example.com/v1/sig=${M}/x ok`],
  [
    "https://api.example.com/v1/items;x=1%2Ftoken%2FZq7b/x",
    `https://api.example.com/v1/items;x=${M}/x`,
    "posted to https://api.example.com/v1/items;x=1%2Ftoken%2FZq7b/x ok",
  ],
  [
    "https://api.example.com/v1/token%2Fab=Zq7cd/x",
    `https://api.example.com/v1/token%2Fab=${M}/x`,
    "posted to https://api.example.com/v1/token%2Fab=Zq7cd/x ok",
  ],
  ["https://api.example.com/hooks%2Fab=cd/x/y", `https://api.example.com/hooks%2Fab=${M}/x/y`, "posted to https://api.example.com/hooks%2Fab=cd/x/y ok"],
  ...[
    "https://api.example.com/v1/abc%2Ftoken%2FZq7value/items",
    "https://api.example.com/v1/token%2F/items",
    "https://api.example.com/hooks%2FZq7abc/more/path",
    "https://api.example.com/x/TOKEN%2fZq7lower/y",
    "https://api.example.com/v1/api_key%2FZq7abc%2FZq7def%2F/items",
    "https://api.example.com/v1/client_secret/%2FZq7lead",
    "https://api.example.com/v1/password%2Freset/x",
    "api.example.com/token%2FZq7bare/x",
    "${base_url}/v1/token%2F${token}/items",
    "https://api.example.com/oauth/token/revoke",
  ].map((url) => [url, url, `posted to ${url} ok`]),
  // A webhook host's first segments go through the segment rule; behind a `${…}` scheme the host is known.
  [
    "https://hooks.slack.com/Zq7AbCdEfGh0123456789xYzQ/B1/Zq7x",
    `https://hooks.slack.com/Zq7AbCdEfGh0123456789xYzQ/${M}`,
    `posted to https://hooks.slack.com/Zq7AbCdEfGh0123456789xYzQ/${M} ok`,
  ],
  [
    "${protocol}://hooks.slack.com/Zq7AbCdEfGh0123456789xYzQ/B1/Zq7x",
    `\${protocol}://hooks.slack.com/${M}/B1/Zq7x`,
    "posted to ${protocol}://hooks.slack.com/Zq7AbCdEfGh0123456789xYzQ/B1/Zq7x ok",
  ],
  // Among a webhook host's first segments the segment after a secret-named one is masked too (B-250 read the host behind a
  // `${…}` scheme as a segment and masked it there).
  [
    "${protocol}://http-intake.logs.datadoghq.com/token/Zq7abc",
    `\${protocol}://http-intake.logs.datadoghq.com/token/${M}`,
    "posted to ${protocol}://http-intake.logs.datadoghq.com/token/Zq7abc ok",
  ],
  [
    "${protocol}://http-intake.logs.datadoghq.eu/keys/Zq7def/x",
    `\${protocol}://http-intake.logs.datadoghq.eu/keys/${M}/x`,
    "posted to ${protocol}://http-intake.logs.datadoghq.eu/keys/Zq7def/x ok",
  ],
  [
    "https://http-intake.logs.datadoghq.com/api_key/Zq7ghi/x",
    `https://http-intake.logs.datadoghq.com/api_key/Zq7ghi/${M}`,
    `posted to https://http-intake.logs.datadoghq.com/api_key/Zq7ghi/${M} ok`,
  ],
  ["${protocol}://svc:Zq7pw@api.example.com/x", `\${protocol}://${M}/x`, "posted to ${protocol}://svc:Zq7pw@api.example.com/x ok", "@api.example.com"],
  [
    "${protocol}://svc:Zq7pw@hooks.slack.com/services/T1/B1/Zq7x",
    `\${protocol}://${M}/services/T1/B1/Zq7x`,
    "posted to ${protocol}://svc:Zq7pw@hooks.slack.com/services/T1/B1/Zq7x ok",
    "@hooks.slack.com",
  ],
];

/** The positions of `input` that `output`, `input` with spans of it masked, still shows: its text between markers, aligned from the left. */
function shownPositions(input, output) {
  const chunks = output.split(M);
  const shown = new Set();
  let at = 0;
  chunks.forEach((chunk, n) => {
    const last = n === chunks.length - 1;
    const from = n === 0 ? 0 : last ? input.length - chunk.length : input.indexOf(chunk, at + 1);
    assert.ok(from >= at + (n > 0 ? 1 : 0) && input.startsWith(chunk, from) && (n > 0 || !last || chunk === input), `${output} masks spans of ${input}`);
    for (let k = from; k < from + chunk.length; k++) shown.add(k);
    at = from + chunk.length;
  });
  return shown;
}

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
  [`{"body":"{\\"client_secret\\":\\"${secret(token(18))}\\",\\"user\\":\\"bob\\"}"}`, `{"body":"${M}"}`],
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

test("run logs: an encoded query's terms, a literal compared first, >= and <, a ${…} scheme and the segment after /token/ are masked (FIX-002)", () => {
  const { value } = redactLogs([...FIX_LOGS.map(([input]) => input), ...FIX_LOG_NEGATIVES]);
  assert.deepEqual(value, [...FIX_LOGS.map(([, expected]) => expected), ...FIX_LOG_NEGATIVES]);
  for (const [, expected] of FIX_LOGS) assert.equal(redactLogs([expected]).value[0], expected, "masking twice changes nothing");
});

test("the journal reads a kept script as code: what a string ending in a secret name is joined to, however, and the statement after it are masked (FIX-002, B-276)", () => {
  const secrets = [s(), s(), s()];
  const script = [
    `var u = 'https://api.example.com/x?token=' + '${secrets[0]}';`,
    `r.setEndpoint('https://api.example.com/x?api_key=' + key); current.u_token == '${secrets[1]}';`,
    `gs.info("API token: " + token);\nvar password = "${secrets[2]}";`,
  ].join("\n");
  const line = maskJournalLine({ kind: "started", script });
  assert.equal(line.scriptMasked, true);
  for (const secret of secrets) assert.ok(!line.script.includes(secret), line.script);
  assert.ok(line.script.includes("' + key); current.u_token == '"), "the code joined to a string and the comparison after it stay");
  // The nine ways a string's end goes on, after a URL's secret-named parameter and after `API token: `: a literal joined
  // to it, then a statement with a secret; each script on its own, so that no reading of an earlier one helps.
  const joins = [
    (x) => ` + ${x}`,
    (x) => ` +${x}`,
    (x) => `+ ${x}`,
    (x) => `+${x}`,
    (x) => `.concat(${x})`,
    (x) => `, ${x}`,
    () => "",
    () => ")",
    (x) => ` += ${x}`,
  ];
  for (const head of ["'https://api.example.com/v1/items?api_key='", '"API token: "']) {
    joins.forEach((join, n) => {
      const kept = [s(), s()];
      const literal = n % 2 ? `"${kept[0]}"` : `'${kept[0]}'`;
      const first = n === 6 ? `var u = ${head};` : n === 7 ? `r.setEndpoint(${head});` : `gs.info(${head}${join(literal)});`;
      const after = n === 7 ? `r.setBasicAuth('admin', '${kept[1]}');` : `var password = '${kept[1]}';`;
      const masked = maskJournalLine({ kind: "started", script: `${first}\n${after}` }).script;
      for (const secret of n === 6 || n === 7 ? [kept[1]] : kept) assert.ok(!masked.includes(secret), masked);
      // A string is no target of `+=` (n 8): that script does not parse, so only its outline stays (FIX-118).
      assert.ok(masked.startsWith(n === 8 ? "gs.info(" : first.slice(0, first.indexOf(head) + 1)), masked);
    });
  }
});

test("a reason shaped like code keeps none of the values B-250 masked in it; a value of prose after a stray quote stays masked (FIX-002)", () => {
  const cases = [
    // A string that ends in a secret name and its operator, joined to a value by `+=`, `.concat(` or `,`; a `,` that more
    // of a value follows; the statement after a string joined to code.
    [`fix: u = 'client_secret=' += "${s()}"`, `fix: u = '${M}' += "${M}"`],
    [`see gs.info('API token: ' + token); u = "password: ", "${s()}")`, `see gs.info('${M}' + token); u = "${M}", "${M}")`],
    [`rotate x = 'client_secret='.concat("${s()}") now`, `rotate x = '${M}'.concat("${M}") now`],
    [`fix r.setEndpoint('client_secret='; apiKey=,${s()} then`, `fix r.setEndpoint('${M}'; apiKey=${M} then`],
    [`fix: r.setEndpoint('https://api.example.com/v1/items?api_key='+key); var password = '${s()}';`, `fix: r.setEndpoint('${M}'+key); var password = '${M}';`],
    // Values of prose that start with a sign or a stop, after a stray quote: still values.
    [`note: "x token = "+${s()}=" ok`, `note: "${M}"${M}"${M}`],
    [`said "z api_key = ";${s()}+" done`, `said "${M}"${M}"${M}`],
    [`a, 'b access_token: ' ${s()}/' ok`, `a, '${M}'${M}'${M}`],
    [`it is 'a token = ')${s()}' ok`, `it is '${M}'${M}'${M}`],
    [`user 'x password = ",${s()}" ok`, `user '${M}`],
    [`user 'x secret: '.${s()};' ok`, `user '${M}'${M}'${M}`],
  ];
  for (const [reason, expected] of cases) {
    assert.equal(sanitiseReason(reason), expected, reason);
    assert.equal(maskJournalLine({ kind: "started", reason }).reason, expected, `${reason}: the journal's reason`);
  }
});

test("an object's key after a label that ends in a secret name is read as a name, and its value masked, in every field (FIX-002)", () => {
  const value = s();
  const fields = [
    ["a condition", maskText(`var body = {"label": "Password:", "password": "${value}"};`)],
    ["a log line", redactLogs([`{"error":"Invalid client_secret:","client_secret":"${value}"}`]).value[0]],
    ["the journal's script", maskJournalLine({ kind: "started", script: `var body = {"label": "Password:", "password": "${value}"};` }).script],
    ["the journal's reason", maskJournalLine({ kind: "started", reason: `{"error":"Invalid client_secret:","client_secret":"${value}"}` }).reason],
    [
      "an outcome's failure",
      maskJournalLine({ kind: "finished", outcome: { ok: false, failure: `*** Script: {"status":"failed","reason":"bad password:","password":"${value}"}` } })
        .outcome.failure,
    ],
    ["a reason", sanitiseReason(`retry with {"msg":"token:","token":"${value}"}`)],
  ];
  for (const [field, masked] of fields) {
    assert.ok(!masked.includes(value), `${field}: ${masked}`);
    assert.match(masked, /"(password|client_secret|token)": ?"\[REDACTED:secret\]"/, `${field}: the key stays`);
  }
});

test("in a log line, commented-out code after a statement's end that only comments follow is read as text, so its secret is masked (FIX-002)", () => {
  const value = s();
  const reason = `drop the debug line gs.info('API token: ' + t); // x = 1; gr.u_token = '${value}';`;
  const failure = `Evaluator: failed\n==> 3: gs.info("API token: " + t); // old: x = 1; current.u_password = "${value}";`;
  const fields = [
    ["a run log", redactLogs([`gs.info("API token: " + t); /* x = 1; var password = "${value}"; */`]).value[0]],
    ["a reason", sanitiseReason(reason)],
    ["the journal's reason", maskJournalLine({ kind: "started", reason }).reason],
    ["an outcome's failure", maskJournalLine({ kind: "finished", outcome: { ok: false, failure } }).outcome.failure],
  ];
  assert.deepEqual(
    fields.filter(([, masked]) => masked.includes(value)).map(([field, masked]) => `${field}: ${masked}`),
    [],
  );
  for (const [field, masked] of fields)
    assert.match(masked, /gs\.info\((["'])\[REDACTED:secret\]\1 \+ t\); (\/\/|\/\*) (old: )?x = 1; /, `${field}: the code before it stays`);
});

test("in a reason, a block comment left open (its `*/` written as `* /`) keeps no later line comment from being looked through (FIX-002)", () => {
  const value = s();
  const masked = sanitiseReason(`gs.info('API access_token: ', t); /* old: current.token = '${value}'; */ gs.warn('Using client_secret=', k); // TODO z`);
  assert.ok(!masked.includes(value), masked);
  assert.ok(masked.startsWith(`gs.info('${M}', t); /* old: current.token = '`), `the string's end stays: ${masked}`);
});

test("a literal that is only a secret-named term with an empty value, before prose, opens the value as B-250 read it, in every field (FIX-002)", () => {
  const value = s();
  const fields = [
    ["a reason", sanitiseReason(`rotate creds: set 'client_secret=' to ${value} per CHG0012345`)],
    [
      "an outcome's failure",
      maskJournalLine({ kind: "finished", outcome: { ok: false, failure: `*** Script: missing "api_key=" ${value} in request` } }).outcome.failure,
    ],
    ["a condition", maskText(`x = 'client_secret=' then ${value}`)],
    ["a log line", redactLogs([`note: "token==" ${value} here`]).value[0]],
  ];
  assert.deepEqual(
    fields.filter(([, masked]) => masked.includes(value)).map(([field, masked]) => `${field}: ${masked}`),
    [],
  );
  for (const [field, masked] of fields)
    assert.match(masked, /(['"])(client_secret=|api_key=|token==|\[REDACTED:secret\])\1 ?\[REDACTED:secret\]$/, `${field}: ${masked}`);
});

test("in a log line, a value read as B-250 read it is read again at a secret-named name that white space parts from its operator (FIX-002)", () => {
  const value = s();
  const fields = [
    [
      "an outcome's failure",
      maskJournalLine({
        kind: "finished",
        outcome: { ok: false, failure: `gs.info('API token: ', t); /* note */ gs.warn("Using client_secret=", k); // var apiKey = "${value}";` },
      }).outcome.failure,
      `gs.info('${M}', t); /* note */ gs.warn("${M}"`,
    ],
    [
      "a log line",
      redactLogs([`gs.warn('Using password: ', a); gs.warn("API access_token=", b); // gr.password = "${value}";`]).value[0],
      `gs.warn('${M}', a); gs.warn("${M}"`,
    ],
  ];
  assert.deepEqual(
    fields.filter(([, masked]) => masked.includes(value)).map(([field, masked]) => `${field}: ${masked}`),
    [],
  );
  for (const [field, masked, kept] of fields) assert.ok(masked.startsWith(kept), `${field}: the code before it stays: ${masked}`);
});

test("after a quoted empty term read as B-250 read it, a getter compared in what it took is read at its call (FIX-002)", () => {
  const value = s();
  const shown = [];
  for (const input of [
    `"client_secret=" apiKey=1 (current.getValue("u_secret") == "${value}")`,
    `'api_key=' token=a (gr.getValue('u_password') == '${value}')`,
    `"password=" apiKey=if (current.getValue("u_secret") == "${value}")`,
  ]) {
    for (const [field, masked] of [
      ["a log line", redactLogs([input]).value[0]],
      ["a reason", sanitiseReason(input)],
      ["a condition", maskText(input)],
    ])
      if (masked.includes(value)) shown.push(`${field}: ${masked}`);
  }
  assert.deepEqual(shown, []);
});

test("a string that ends in a secret name and its operator is an operand: a name or call right after it reads as no code, `in` as an operator (FIX-002)", () => {
  const value = s();
  const shown = [];
  for (const input of [
    // Two operands side by side: the string's end is read as B-250 read it.
    `'token=' ${value}.call(1)`,
    `"API token: " ${value}();`,
    `x = 'password: ' ${value}(a)`,
    // `in` and `instanceof` are operators after an operand, so the statement after them reads as code.
    `if ('API token: ' in p) var password = '${value}';`,
    `gs.info('API token: ' + (k in obj)); var password = '${value}';`,
  ]) {
    for (const [field, masked] of [
      ["a condition", maskText(input)],
      ["the journal's script", maskJournalLine({ kind: "started", script: input }).script],
    ])
      if (masked.includes(value)) shown.push(`${field}: ${masked}`);
  }
  assert.deepEqual(shown, []);
});

test("in a condition and the journal's script too, a value read as B-250 read it is read again at a secret-named name that white space parts from its operator (FIX-002)", () => {
  const value = s();
  const shown = [];
  for (const input of [
    `gs.info("API token: " abc); var password = "${value}";`,
    `gs.info("API token: " abc);\nvar password = "${value}";`,
    `log("password: " t)\ngr.u_token = "${value}";`,
  ]) {
    for (const [field, masked] of [
      ["a condition", maskText(input)],
      ["the journal's script", maskJournalLine({ kind: "started", script: input }).script],
    ])
      if (masked.includes(value)) shown.push(`${field}: ${masked}`);
  }
  assert.deepEqual(shown, []);
});

test("after a string that ends in a secret name and its operator, a block that a condition's `)` opens reads as code (FIX-002)", () => {
  const value = s();
  const shown = [];
  for (const input of [`if (msg == "API token: ") { var token = "${value}"; }`, `if (s.indexOf('password: ') > -1) {\n  current.u_password = '${value}';\n}`]) {
    for (const [field, masked] of [
      ["a condition", maskText(input)],
      ["the journal's script", maskJournalLine({ kind: "started", script: input }).script],
    ])
      if (masked.includes(value) || !masked.includes("{")) shown.push(`${field}: ${masked}`);
  }
  assert.deepEqual(shown, []);
});

test("URLs: FIX-002 shows no part of a URL that B-250 masked, as an endpoint or in a log line, but a host behind a ${…} scheme", () => {
  for (const [url, endpoint, logged, host = ""] of B250_URLS) {
    const line = `posted to ${url} ok`;
    for (const [input, before, now] of [
      [url, endpoint, maskUrl(url)],
      [line, logged, redactLogs([line]).value[0]],
    ]) {
      const masked = shownPositions(input, before);
      const at = host ? input.indexOf(host) : -1;
      const more = [...shownPositions(input, now)].filter((k) => !masked.has(k) && !(at >= 0 && k >= at && k < at + host.length));
      assert.deepEqual(more, [], `${input}: B-250 ${before}, now ${now}`);
    }
  }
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
      const masked = Object.entries(spec?.kinds ?? {}).filter(
        // It stored an override's default as it is.
        ([field, kind]) => ["text", "query", "url", "trigger"].includes(kind) && field !== "default_value",
      );
      const rules = masked.map(([field, rule]) => [spec.fields.indexOf(field), rule]);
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
    // A URL's value glued to the name it is compared with: the URL is masked first, and its marker reads as the name.
    ["text", `${PROTOCOL}://h.example.com/key/abccurrent.u_token == "${S}"`],
  ]) {
    const stored = releasedText(original);
    const shown = maskText(stored, mode);
    assert.ok(!shown.includes(S), `${JSON.stringify(stored)} -> ${JSON.stringify(shown)}`);
    assert.equal(maskText(shown, mode), shown, "masking twice changes nothing");
  }
  assert.equal(releasedText(`current.u_token == "${S}"`), `current.u_token =${M} "${S}"`, "the released shape");
  assert.equal(maskText(`current.u_token =${M} "${S}" ? "a" : "b"`), `current.u_token =${M} "${M}" ? "${M}" : "${M}"`, "a compared value");
  // A word after the marker is an identifier: `previous.u_token` stays. Text that reads the same is masked the same at once.
  assert.equal(maskText(`current.u_token =${M} previous.u_token`), `current.u_token =${M} previous.u_token`);
  assert.equal(maskText(`token =${S} "${S}"`), `token =${M} "${M}"`);
});

test("what the released masking left after its marker on `==` is masked in a log line, a failure and a reason as in a condition (FIX-181)", () => {
  const S = "plainaword";
  const surfaces = (x) => [
    ["a condition", maskText(x)],
    ["a log line", maskLogLine(x).value],
    ["a kept log", redactLogs([x]).value[0]],
    ["an outcome's failure", maskJournalLine({ kind: "finished", outcome: { ok: false, failure: x } }).outcome.failure],
    ["a reason", sanitiseReason(x)],
    ["the journal's reason", maskJournalLine({ kind: "started", reason: x }).reason],
  ];
  for (const stored of [
    `u_token=${M}"${S}"`,
    `current.u_token =${M} '${S}' && x`,
    `it's off: current.u_token =${M} "${S}"`,
    // Over a line break, and beside a regular expression whose quotes mislead the line's.
    `current.u_token =${M}\n"${S}" && b == 'c'`,
    `x['password'] =${M}\r\n  '${S}'\nnext line`,
    `foo('a', u_token :${M}\n'${S}')`,
    `current.getValue('u_token') =${M}\n"${S}"`,
    `/['"]/.test(z) && u_token =${M}'${S}'`,
    `/['"]/.test(z) && x['password']=${M}'${S}'\nnext line`,
  ]) {
    for (const [surface, shown] of surfaces(stored)) {
      assert.ok(!shown.includes(S), `${surface}: ${JSON.stringify(stored)} -> ${JSON.stringify(shown)}`);
    }
    const once = maskLogLine(stored).value;
    assert.equal(maskLogLine(once).value, once, "masking twice changes nothing");
  }
  assert.equal(maskLogLine(`current.u_token =${M}\n"${S}" ok`).value, `current.u_token =${M}\n"${M}" ok`, "the marker's place and the text after it stay");
});

test("a string's end, a stray quote and an apostrophe after a marker start no value in a log line (FIX-181)", () => {
  for (const kept of [
    `token=${M}'s owner is gone`,
    `token =${M}'s owner is gone\nsecond line\nit's fine here`,
    `token=${M}"\nnext line, 3 rows`,
    `token=${M}\n"Import finished" 12 rows`,
  ]) {
    assert.equal(maskLogLine(kept).value, kept);
  }
  assert.equal(maskLogLine(`r.get('https://h.example.com/x?token=${M}')\nrows read`).value, `r.get('${M}')\nrows read`);
  // A fresh value: its text goes, and nothing read as a literal after it runs over a line break into the next line.
  assert.equal(maskLogLine("password=abc's owner is gone\nit's fine").value, `password=${M}'s owner is gone\nit's fine`);
  assert.equal(maskLogLine("password=owner1's owner is gone\nit's fine").value, `password=${M}'${M}\nit's fine`);
  assert.equal(maskLogLine(`password=${M}'${M}\nit's fine`).value, `password=${M}'${M}\nit's fine`);
});

test("a quoted key after a masked value stays a key in a log line, so that its own value is masked as before (FIX-181)", () => {
  const S = "Zq7MKHanT4Pu8HnT";
  for (const first of ["abc", "sid=abc}{", M, `${M}}{`])
    for (const quote of ['"', "'", '\\"'])
      for (const [name, operator] of [
        ["Cookie", ":"],
        ["Cookie", ":s="],
        ["password", ":"],
        ["password", " : "],
        ["u_token", "="],
        ["u_token", "=="],
        ["u_token", " != "],
        ["X-API-Key", ", "],
        ["name", ':"u_token","value":'],
      ])
        for (const wrap of ["", quote]) {
          if (operator === ", " && wrap === "") continue;
          for (const field of ["Cookie:", "token=", `${quote}Cookie${quote}:`, `{${quote}token${quote}:`]) {
            const text = `${field}${first}${quote}${name}${quote}${operator}${wrap}${S}${wrap}}`;
            // Only what version 25 hid is held here: some of these forms no version reads as a named value.
            const released = maskAsVersion25(text, "log");
            if (released.includes(S)) continue;
            const once = maskLogLine(text).value;
            assert.ok(!once.includes(S), `${JSON.stringify(text)} -> ${JSON.stringify(once)}`);
            // Version 25 masks a few of these keys only when it reads its own result again; the reading adds no such text.
            if (maskAsVersion25(released, "log") !== released) assert.equal(once, released);
            else assert.equal(maskLogLine(once).value, once, "masking twice changes nothing");
          }
        }
  for (const text of [`{"Cookie":sid=abc}{"Cookie":s=${S}}`, `token=abc"password":"${S}"`, `token=${M}"password":"${S}"`, `token=${M}"password":${S}`])
    assert.ok(!maskLogLine(text).value.includes(S), text);
});

test("the reading of a leftover looks a line's end up once per line and never lowers the count of what is masked (FIX-181)", () => {
  // The characters read in search of a line break, counted and not timed, so that the machine's load decides nothing.
  const searched = (mask) => {
    const original = String.prototype.indexOf;
    let sum = 0;
    String.prototype.indexOf = function (what, from = 0) {
      const at = original.call(this, what, from);
      if (what === "\n") sum += (at < 0 ? this.length : at) - from;
      return at;
    };
    try {
      mask();
    } finally {
      String.prototype.indexOf = original;
    }
    return sum;
  };
  for (const unit of [`u_token=${M}'s `, `u_token=${M}"x" `]) {
    const line = unit.repeat(500);
    const added = searched(() => maskLogLine(line)) - searched(() => maskAsVersion25(line, "log"));
    assert.ok(added < line.length * 20, `${unit}: ${added} characters for a line of ${line.length}`);
  }
  assert.ok(maskLogLine(`'u_token'=${M}= password\r\n:${M}\`QH6pEMueNgvR\nQmUnSGJUXyqD\`\n`).count >= 3);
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
    // A line that names a secret has every literal on it masked whole (FIX-248); a quoted name names one when an operator follows it,
    // and it stays where it is the key of an object.
    const quotedName = shownName !== name;
    const named = !quotedName || /^[ \t]*[=!<>:]/.test(operator);
    const keyOfObject = operator.startsWith(":") && (before === "" || before.endsWith(", "));
    const nameShown = quotedName && named && !keyOfObject ? `${quote}${M}${quote}` : shownName;
    const expected = `${before}${nameShown}${operator}${quote}${M}${quote}${after}`;
    assertCondition(maskText(input), expected, input);
    // In a log line an unquoted value is data: it runs over `)` too.
    const logged = !quote && after === ")" ? expected.slice(0, -1) : expected;
    assert.equal(redactLogs([input]).value[0], logged, JSON.stringify(input));
    assert.equal(maskText(maskText(input)), maskText(input));
  }
  // In an encoded query a value runs to its term's ^, and each @ or , part is masked on its own.
  for (let n = 0; n < 800; n++) {
    const parts = Array.from({ length: 1 + Math.floor(random() * 3) }, () => `Zq${text("ABCabc0123._~+/=!#$%* -", 4, 12)}`);
    const separators = parts.map(() => one(["@", ","]));
    const join = (values) => values.map((value, i) => (i ? separators[i] : "") + value).join("");
    const head = `${one(["", "active=true^", "^NQstate=1^"])}${one(["u_token", "u_api_key", "ORu_password", "u_ref.u_client_secret"])}${one(["=", "!=", "LIKE", "STARTSWITH", "NOT LIKE", "IN"])}`;
    const tail = one(["", "^state=1", "^ORpriority=2^EQ"]);
    // A word operator's value is masked whole (FIX-248), where the others' parts are masked each.
    const expected = `${head}${/LIKE$|STARTSWITH$/.test(head) ? M : join(parts.map(() => M))}${tail}`;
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

test("property (FIX-002): a literal compared first, an encoded-query term in text and an IN list are masked whole or part by part, and masking twice changes nothing", () => {
  const random = mulberry32(2003);
  const one = (list) => list[Math.floor(random() * list.length)];
  const text = (alphabet, min, max) => Array.from({ length: min + Math.floor(random() * (max - min + 1)) }, () => one(alphabet)).join("");
  // A literal (quoted, or a number) compared with a secret-named operand on its right, also through a getter.
  for (let n = 0; n < 1000; n++) {
    const quote = one(['"', "'", "`", ""]);
    const literal = quote ? `Zq${text(`${B62}_~+/=!#$%*-:.( ,;&^)]}<>|@${quote === "'" ? '"' : "'"}`, 4, 24)}` : text("123456789", 4, 9);
    const space = one(["", " ", "  ", "\n"]);
    const operand = one([
      "current.u_token",
      "current.u_api_key.toString()",
      "String(current.u_password)",
      "current.getValue('u_token')",
      'gs.getProperty("x_acme.api_key")',
      "gs.getProperty('x_acme.client_secret', '')",
    ]);
    const shape = (value) =>
      `${one(["", "if (", "x && ", "answer = "])}${quote}${value}${quote}${space}${one(["==", "===", "!=", "!==", "<>", ">=", "<=", ">", "<"])}${space}${operand}${one(["", ")", " && y", ";"])}`;
    const input = shape(literal);
    const expected = input.replace(`${quote}${literal}${quote}`, `${quote}${M}${quote}`);
    // A getter's key in a secret's value, where the condition does not parse, is hidden too (FIX-147): it exposes nothing.
    const keyShown = (text) => text.replace(/(getProperty|getValue)\((["'])(?:\[REDACTED:secret\]|[\w.]+)\2/, (call, name, q) => `${name}(${q}key${q}`);
    assertCondition(keyShown(maskText(input)), keyShown(expected), input);
    assert.equal(maskText(maskText(input)), maskText(input));
  }
  // An encoded query inside a string literal: whatever its operator, each @ or , part of the value is masked on its own,
  // up to the term's ^ or the literal's end, also over white space, `;&)]}<>|`, escaped quotes and quotes of the other
  // kind, also after an earlier term that holds such a quote.
  const units = [...`${B62}_~+/=!#$%*-:.`, " ", ";", "&", ")", "]", "}", "<", ">", "|", "\\'", '\\"'];
  for (let n = 0; n < 800; n++) {
    const quote = one(["'", '"']);
    const other = quote === "'" ? '"' : "'";
    const parts = Array.from({ length: 1 + Math.floor(random() * 3) }, () => `Zq${text([...units, other], 4, 12)}`);
    const separators = parts.map(() => one(["@", ","]));
    const join = (values) => values.map((value, i) => (i ? separators[i] : "") + value).join("");
    const masked = join(parts.map((part) => M + part.slice(part.trimEnd().length)));
    const before = one(["", "active=true^", "state=2^", `short_descriptionLIKE${other}urgent${other}^`, `short_description=it${other}s down^`]);
    const head = `${before}${one(["u_token", "u_api_key", "ORu_password", "NQu_ref.u_client_secret"])}${one(["LIKE", "NOT LIKE", "STARTSWITH", "ENDSWITH", "IN", "NOT IN", "DYNAMIC", "CHANGESTO", "BETWEEN", "=", "!=", ">=", "<="])}`;
    const tail = one(["", "^state=1", "^ORpriority=2^EQ"]);
    const input = `gr.addEncodedQuery(${quote}${head}${join(parts)}${tail}${quote});`;
    const expected = `gr.addEncodedQuery(${quote}${head}${masked}${tail}${quote});`;
    assertCondition(maskText(input), expected, input);
    assert.equal(maskText(maskText(input)), maskText(input));
    // In a log line the term's literal names a secret, so it is masked whole.
    assert.equal(redactLogs([`q=${quote}${head}${join(parts)}${tail}${quote} done`]).value[0], `q=${quote}${M}${quote} done`, input);
  }
  // SQL's IN list in a join clause: every element, quoted or a number, is masked on its own.
  for (let n = 0; n < 500; n++) {
    const elements = Array.from({ length: 1 + Math.floor(random() * 4) }, () =>
      random() < 0.7 ? `'Zq${text(`${B62} ,)(%_-`, 3, 12)}'` : text("123456789", 3, 7),
    );
    const shown = elements.map((element) => (element.startsWith("'") ? `'${M}'` : M));
    const separator = one([", ", ",", " , "]);
    const head = `${one(["inc_u_token", "inc_u_api_key", "tsk_u_password"])} ${one(["IN", "NOT IN", "in", "not in"])} `;
    const input = `${head}(${elements.join(separator)}) AND inc_active = 1`;
    const expected = `${head}(${shown.join(separator)}) AND inc_active = 1`;
    assertCondition(maskText(input), expected, input);
    assert.equal(maskText(maskText(input)), maskText(input));
  }
});

test("property (FIX-002): in conditions with stray quotes in comments and regular expressions, every value is masked and masking twice changes nothing", () => {
  const random = mulberry32(2004);
  const one = (list) => list[Math.floor(random() * list.length)];
  let made = 0;
  const value = () => `Zq7v${(made++).toString(36)}${one(["", " x", ";y", "&z", ")w", ", v", "@u"])}`;
  const bare = () => `Zq7v${(made++).toString(36)}`;
  const literal = (quote) => `${quote}${value()}${quote}`;
  const term = (quote) =>
    one([
      () => "active=true",
      () => "state!=3",
      () => (quote === '"' ? "short_description=it's down" : 'short_descriptionLIKE"urgent"'),
      () => `u_tokenLIKE${value()}`,
      () => `u_api_keyIN${value()},${value()}`,
      () => `u_password=${value()}`,
      () => `ORu_secretSTARTSWITH${value()}`,
    ])();
  const statement = () =>
    one([
      () => {
        const quote = one(["'", '"']);
        return `gr.addEncodedQuery(${quote}${Array.from({ length: 1 + Math.floor(random() * 3) }, () => term(quote)).join("^")}${quote})`;
      },
      () => {
        const quote = one(["'", '"']);
        const argument = () =>
          one([
            () => literal(quote),
            () => `${literal(quote)} + ${literal(quote)}`,
            () => `x + ${literal(quote)}`,
            () => `${literal(quote)} + x`,
            () => "current.u_x",
            () => `foo('x', ${literal(quote)})`,
            () => `foo('client_secret', ${literal(quote)})`,
          ])();
        return `g_form.setValue(${quote}u_password${quote}, ${argument()}, ${argument()})`;
      },
      () => `if (/['"]/.test(x)) answer = true`,
      () => "// note: the ` key and it's done\n",
      () => "/* 'x */ y = 1",
      () => `current.u_token == ${literal(one(["'", '"']))}`,
      () => `${literal("'")} == current.u_api_key`,
      () => `r.setEndpoint('https://api.example.com/token/${value()}/items')`,
      () => `var q = \`u_tokenLIKE${value()}\``,
      () => `gr.addEncodedQuery("q='u_tokenLIKE${value()}'^u_api_keyLIKE${value()}")`,
      () => `var m = "see 'u_tokenLIKE${value()}'${value()}"`,
      () => `gs.setProperty('x_acme.api_key', ${literal("'")}, 'desc')`,
      // A division after `++`, and terms in comments, whose values end at a quote of either kind, their `^` or the comment's end.
      () => "n = a++ / 2",
      () => `// gr.addEncodedQuery("active=true^u_tokenLIKE${value()}^state=1")\n`,
      () => `/* gr.addEncodedQuery('active=true^u_passwordIN${value()},${value()}') */ y = 1`,
      () => `/* x^u_api_keyLIKE${value()} */ y = 1`,
      // Values that their own quote opens, in comments too, and values glued to the secret-named name after them.
      () => `// filter: active=true^u_token=${literal("'")}\n`,
      () => `/* "active=true^u_password=${literal("'")}^state=1" */ y = 1`,
      () => `// x "u_token=${literal("'")}"\n`,
      () => `x = "\${protocol}://h/key/${value()}current.u_token == ${literal("'")}"`,
      () => `r.setEndpoint('\${protocol}://http-intake.logs.datadoghq.com/token/${value()}')`,
      // Broken text: a URL glued to a name and its `=`, a call glued into a compared operand after a marker.
      () => `x = \${protocol}://h/key/${value()}u_token=${literal("'")}`,
      () => `https://h/key/${value()} == current.u_tokengr.addQuery('u_password', ${literal("'")})`,
      // Broken text: URLs that took a name and any operator, or the value's start too; quotes glued to terms; values that
      // took a call's start.
      () => `x = \${protocol}://h/key/${bare()}password==${literal("'")}`,
      () => `x = \${protocol}://h/token/${bare()}u_token=${bare()}${literal("'")}`,
      () => `user 'bobu_token=u_note=${literal("'")}`,
      () => `user 'bobpassword==${literal("'")}'`,
      () => `password=='r.setBasicAuth('u', ${literal("'")})`,
      // Strings that end in a secret name and its operator, joined to a value; what the released masking left in comments.
      () => `var u = 'https://h/x?token=' + ${literal("'")} + "&f=1"`,
      () => `gs.info("API token: " + token);\nvar password = ${literal('"')}`,
      () => `// if (current.u_token =${M} '${one([" ", "-", "."])}${bare()}') x = 1;\n`,
      // Well-formed: a quoted URL whose last part holds a secret-named parameter, then a secret compared or passed.
      () => `current.u_url == 'https://h/x?api_key=${bare()}&f=1' && current.u_token == ${literal("'")}`,
      () => `var u = "https://h/x?token=${bare()}";\ncurrent.u_password = ${literal('"')}`,
      () => `r.setEndpoint('https://h/x?client_secret=${bare()}#top'); r.setBasicAuth('svc', ${literal("'")})`,
      () => `r.setEndpoint("https://h/key/${bare()}u_token=${bare()}"); current.u_token = ${literal('"')}`,
    ])();
  for (let n = 0; n < 2000; n++) {
    const input = Array.from({ length: 1 + Math.floor(random() * 4) }, statement).join(one(["; ", ";\n", " && "]));
    const masked = maskText(input);
    assert.doesNotMatch(masked, /Zq7v/, `${JSON.stringify(input)} -> ${JSON.stringify(masked)}`);
    assert.equal(maskText(masked), masked, JSON.stringify(input));
  }
});

test("property (FIX-002): what masking stores and shows masks to itself, also text whose structure a first pass breaks", () => {
  const random = mulberry32(2005);
  const one = (list) => list[Math.floor(random() * list.length)];
  // The shapes a first pass leaves to a second: two `${…}://` URLs glued, the start of a call taken into a value, a
  // backslash taken into a value, a closing quote glued to a field name; and fragments around them.
  const fragments = [
    "${p}://u:p@h/x${p}://u:p@h/x",
    "g_form.setValue('u_password', ",
    "foo('client_secret', ",
    "token = ab\\'Zq7cd' == current.u_token",
    "' 'u_token=",
    `Run 'active=true first"`,
    ...["'", '"', "`", "\\'", "/['\"]/", "// the ` key\n", "/* 'x */ ", "\n", " ", ",", "^", "^^", "+", " + ", "(", ")", ";"],
    ...["u_tokenLIKE", "u_token=", "u_api_keyIN", "active=true", "short_description=it's", "password=", "x", "ab", "c d", "1,2"],
    ...["gr.addEncodedQuery(", "gs.getProperty('x.api_key', '')", "current.u_x", "'S'", "'a' + 'b'", "x + 'b'", "CONTAINS", M, "https://h/token/a,b", "${p}"],
    // Quotes that pair wrongly (a prose apostrophe, a division read as a regular expression), terms in comments.
    ...["Can't", '"^u_passwordLIKE', "a++ / 2", "// x^u_tokenLIKE", "/* x^u_tokenLIKE", "*/", `"see 'u_tokenLIKE`, " == ", "token == '"],
    // Values that their own quote opens, values glued to a secret-named name, markers compared.
    ...["^u_token='", "u_tokenLIKE'", "${p}://h/key/", "password: '", ": ", "u_token=' '", '"client_secret"', `${M} == '`],
    ...["${p}://http-intake.logs.datadoghq.com/token/", "https://http-intake.logs.datadoghq.eu/v1/"],
    ...["u_token='", "current.u_tokengr.addQuery('u_password', ", "r.setBasicAuth('u', ", "'u_tokenLIKEtoken == '"],
    // URLs that took a name and an operator, quotes glued to terms, values that took a call's start.
    ...["password==", "password!=", "u_tokenLIKE", "'bobpassword=", "u_note='", "g_form.setValue(", "r.setBasicAuth(", "${p}://h/token/a"],
  ];
  const masks = [
    ["text", (text) => maskText(text)],
    ["query", (text) => maskText(text, "query")],
    ["url", (text) => maskUrl(text)],
    ["log", (text) => redactLogs([text]).value[0]],
    ["result", (text) => redactValue(text).value],
  ];
  for (let n = 0; n < 1500; n++) {
    const input = Array.from({ length: 1 + Math.floor(random() * 12) }, () => one(fragments)).join("");
    for (const [what, mask] of masks) {
      const once = mask(input);
      assert.equal(mask(once), once, `${what}: ${JSON.stringify(input)}`);
    }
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
 * The data and the code of the masking, per version: a change to either needs a new entry in `versions`
 * of src/mask/masking.json, with what it does and whether it relaxes, and its hashes here (B-250, B-240).
 * `data` holds the versions too, so neither what an entry says nor its `relaxes` changes unseen.
 * `engine` is the tokens of build/mask/*.js, so a comment or a line break changes nothing. A change that
 * has not landed yet stays in its version. The hashes of versions 6 to 8 were of other files.
 */
const PINNED = {
  9: {
    data: "06bfa55f6b0f125f9e2315580aedaf0671e711050b0657639cb67d0e525143d1",
    engine: "9ce28c2ab928d75ebee37f57e1d466762304c7c3a3c329db00863ffb0abeea89",
  },
  10: {
    data: "29e731577c169cb4f5531807def2269669d2b86090de3404734104ed0ff3a6e4",
    engine: "db650087fb74904837e621fe92010149049d0080a5484125063271c223efa3b1",
  },
  11: {
    data: "c0bddffdddf4271510512ea81f996024ccde41e5c281001bf1debdba3fcfc709",
    engine: "b16dd1ce74bfdc511981dea8346200aed2b7ab5947b2964144172444317aa992",
  },
  12: {
    data: "a26abc02a9a78ad5c9ed0cc55748e40c6edd1fb6d342e41f4a12a6b104f21cea",
    engine: "868b06c6a93ebb66da719707016e8c5bbb9039dca2dbcd89e4e63d60db4dff5d",
  },
  13: {
    data: "6a5c66e52e85caaa67e5835d93de74de5a49fe72a9d6c45a293fa1ce2dc67125",
    engine: "f0eeb5b4fc5d4fb92197285a712c339552fb78c51ba0f316dc730bd55ecd366a",
  },
  14: {
    data: "4e4317027415307ec022338f03809604801b2ec6cd519b5c219c36f72e5f8c5b",
    engine: "8635f23c1673e79678e4615841b96021d972058aaf1399e2510b248d46099c84",
  },
  15: {
    data: "820de9a63693fc788694ab0fe8b95d18e2e4b1a6f687bc3a2d36a02da0287391",
    engine: "3ea07505ae8a1b728ab0f76ec6902e3441555ba1b6b631f3115573a1715eb3c1",
  },
  16: {
    data: "2b0287008a1da4d014c6cbfe40718f8e2a241290e558bfcae60572f800772da0",
    engine: "b3c47f77b7f8809b81bbebd6ae18c10118d67a18b9513be12b9b6379c8598592",
  },
  17: {
    data: "32416a037fbe5340efc59f43a24f81e90ec5fffe828ac125cc8c555f5bb72d7c",
    engine: "7a57a4a54f069ff7d491b53d4dd293dae1f8a7cc85116b78baca307200df4e29",
  },
  18: {
    data: "080daef134a42084f8f38ff6e8653ec95a013c54b7ee95cb53dd51900036ec28",
    engine: "64c1bd7cc78ae71071c55b72feb0cde1926a63caae373cfca5b058a3b55106ef",
  },
  19: {
    data: "2e2750d78506f96efcc8fd5aea3094d409193b34cf5fa7498a9a7de423e85a99",
    engine: "b55551438f6d7eb8f4f8677a25b35edd343da6305ed666b0385d0b9d788e4ca5",
  },
  20: {
    data: "b30cab79890129f9bb7d23fe8c5153cc1efc6a56a2a4f0ad6da6100192ea4d32",
    engine: "a7e410e380a9f1781a262e28cdc23e9c4a447a94f8f951d14fde42e500fad304",
  },
  21: {
    data: "e017e375b1966e378f8d5a5ac434f2af2a8f1007edc2f4943f49d0c1e9f659be",
    engine: "703f7c9f8dfa597dfd02da919d659f269481d4ef8eaee33270f22e6d0cef8cc7",
  },
  22: {
    data: "4b596b375973fb5e1e6e17e0e95c2dac18224989914850c502770e482e08cf86",
    engine: "7c2e6384cce81d90d7ac3d0160c2ce6e4eec6f911863e3ff460f31e4a61b4d73",
  },
  23: {
    data: "d112bb741d0420e2e6bffbd83556e3d5d02891dfa5b056337614c26f7b44bccd",
    engine: "d111ce9942e30f18381abc6ff9ee8144f4afb43c6e706d0a7593543eaca4324b",
  },
  24: {
    data: "a9c0b939f0465af102f2d10c78839b63321d12b96238f8c6a6ef10602608eb0e",
    engine: "b0c48e634bff08155046ae0ef25c33a24385a8dce7c0335edd78ce3474b9fd10",
  },
  25: {
    data: "d2c86f2ff3b464f2d1f9d2e5fffe1c4542ce696bd7eb5cceb16eded28b7ae7f9",
    engine: "b309448f68a56c79803c5c4d5a37d71a50c1b2739e5343fa1cf6ac89c9cb1fad",
  },
  26: {
    data: "61d1550e52a2d0d0cdce3d55a77479832fcca1251af05bee66a4a0e1824702c0",
    engine: "eb0569fc9efacab1954e02d0e1fc310556a2fa29291e82899dc77bd1e8bdd898",
  },
};

/** The tokens of a module, without comments and white space. */
const tokensOf = (code) => [...tokenizer(code, { ecmaVersion: "latest", sourceType: "module" })].map(({ start, end }) => code.slice(start, end)).join(" ");

test("the data and the code of the masking are pinned per masking version (B-240 AC3)", () => {
  const dir = new URL("../build/mask/", import.meta.url);
  const { $comment: _comment, ...data } = JSON.parse(readFileSync(new URL("masking.json", dir), "utf8"));
  const { versions } = data;
  assert.deepEqual(
    versions.map((entry) => entry.version),
    Array.from({ length: MASK_VERSION }, (_, i) => i + 1),
    "every version is recorded, in order, and the last one is MASK_VERSION",
  );
  for (const entry of versions) {
    assert.equal(typeof entry.relaxes, "boolean", `version ${entry.version} says whether it relaxes`);
    assert.ok(entry.what.length > 20, `version ${entry.version} says what it does`);
  }
  assert.equal(versions[3].relaxes, true, "version 4 showed content an earlier one hid (OD-36)");
  const modules = readdirSync(dir, { recursive: true })
    .map((name) => String(name).replaceAll("\\", "/"))
    .filter((name) => name.endsWith(".js"));
  assert.deepEqual(modules.sort(), [
    "broken.js",
    "code.js",
    "connection.js",
    "index.js",
    "marker.js",
    "names.js",
    "person.js",
    "query-operators.js",
    "text.js",
  ]);
  const sha256 = (text) => createHash("sha256").update(text).digest("hex");
  const engine = sha256(modules.map((name) => `${name}\n${tokensOf(readFileSync(new URL(name, dir), "utf8"))}`).join("\n"));
  const message = "the masking changed: add a version to src/mask/masking.json, then pin its hashes here";
  assert.deepEqual({ data: sha256(JSON.stringify(data)), engine }, PINNED[MASK_VERSION], message);
});

// --- the corpus through discover: storage, raw/, index.db, pages, kb views and kb grep ------------------

const id = (n) => n.toString(16).padStart(32, "c");
const MSG = id(1);
const MSG_2 = id(2);
const FLOW = id(3);
const BR = id(4);
const INFO = { instanceName: "dev1", build: "glide-test", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "" };
const field = (table, name, extra = []) => [table, name, name, "reference", "sys_user", "32", "0", "0", "1", "0", "global", ...extra];

/** FIX-002's shapes in every masked column: a qualifier, an override, conditions, a trigger, endpoints and a join clause. */
const FIX_ROWS = {
  fields: [
    field("task", "u_vault", ["", "advanced", `javascript:'${s()}' == gs.getProperty('x_acme.api_key', '') ? 'active=true' : 'active=false'`, "", ""]),
    field("task", "u_cipher", ["", "advanced", `javascript:"u_token=" + "${s()}" + "^active=true"`, "", ""]),
    field("task", "u_ledger", ["", "advanced", `javascript:'short_descriptionLIKE"urgent"^u_tokenLIKE${s(6)} ${s(6)}^active=true'`, "", ""]),
    field("task", "u_notice", ["", "advanced", `javascript:var m = "see 'state=1"; var q = "^u_api_keyLIKE${s()}"; current.u_token == '${s()}'`, "", ""]),
  ],
  overrides: [["incident", "u_vault", "task", "0", "", "0", "0", "0", "0", "1", `u_tokenLIKE${s()}^u_api_keyIN${s()},${s()}^sys_id=${GUID}`]],
  business_rules: [
    [
      id(12),
      "incident",
      "Vault guard",
      "before",
      "200",
      "1",
      "1",
      "1",
      "0",
      "0",
      "global",
      "1",
      `u_tokenSTARTSWITH${s()}^u_api_keyNOT IN${s()},${s()}^ORu_password>=${s()}^sys_id=${GUID}`,
      "2026-01-02 03:04:05",
    ],
  ],
  ui_actions: [
    [
      id(13),
      "incident",
      "Rotate",
      "rotate",
      "1",
      "0",
      "1",
      "0",
      "global",
      "1",
      `'${s()}' == current.u_token || gs.getProperty('x_acme.api_key', '') != '${s()}' || current.u_url == '${PROTOCOL}://svc:${s()}@api.example.com/token/${secret(word(6))}/x'`,
      "2026-01-02 03:04:05",
    ],
    [
      id(18),
      "incident",
      "Vault check",
      "vault_check",
      "1",
      "0",
      "1",
      "0",
      "global",
      "1",
      `new GlideRecord('x_acme_vault').addEncodedQuery('u_api_keyIN${s()}, ${s()}^u_passwordLIKE${s()} ${s()}') && gr.addQuery('u_token', 'CONTAINS', '${s()}')`,
      "2026-01-02 03:04:05",
    ],
    [
      id(19),
      "incident",
      "Ledger check",
      "ledger_check",
      "1",
      "0",
      "1",
      "0",
      "global",
      "1",
      `gr.addEncodedQuery('u_passwordLIKE${s(5)}"${s(5)}^u_api_keyLIKE${s(5)};${s(7)}') && gs.setProperty('x_acme.api_key', '${CAPITALS[0]}', 'The vendor key')`,
      "2026-01-02 03:04:05",
    ],
    [
      id(21),
      "incident",
      "Pattern check",
      "pattern_check",
      "1",
      "0",
      "1",
      "0",
      "global",
      "1",
      `/['"]/.test(x) && gr.addEncodedQuery('u_tokenLIKE${s(5)} ${s(5)}') && g_form.setValue('u_password', '${s()}', '${s()}' + '${s()}')`,
      "2026-01-02 03:04:05",
    ],
    [
      id(23),
      "incident",
      "Notice",
      "notice",
      "1",
      "0",
      "1",
      "0",
      "global",
      "1",
      `gs.addInfoMessage("Run 'active=true first"); gr.addEncodedQuery("^u_passwordLIKE${s()}"); current.u_token == '${s()}'`,
      "2026-01-02 03:04:05",
    ],
    [
      id(24),
      "incident",
      "Sync",
      "sync",
      "1",
      "0",
      "1",
      "0",
      "global",
      "1",
      `if (ok) /['"]/.test(s) && gr.addEncodedQuery("state=1^u_tokenLIKE${s()}"); if (current.u_token == '${s()}') y = 1; /* 'u_api_keyLIKE${s()} */ x = current.u_password == '${s()}'; // gr.addEncodedQuery("active=true^u_tokenLIKE${s(5)} ${s(5)}^state=1")`,
      "2026-01-02 03:04:05",
    ],
    [
      id(25),
      "incident",
      "Draft",
      "draft",
      "1",
      "0",
      "1",
      "0",
      "global",
      "1",
      `/* "active=true^u_password='${s()}'^state=1" */ x = 1; ${PROTOCOL}://h.example.com/key/${s()}current.u_token == '${s()}' // filter: active=true^u_token='${s()}'`,
      "2026-01-02 03:04:05",
    ],
  ],
  flow_triggers: [
    [
      id(14),
      FLOW,
      "record_create",
      id(15),
      JSON.stringify({ table: "incident", condition: `u_tokenIN${s()},${s()},${s()}^ORu_secretENDSWITH${s()}^ORsys_id=${GUID}` }),
    ],
  ],
  rest_functions: [
    [id(16), MSG_2, "rotate", "POST", `${PROTOCOL}://svc:${s()}@api.vendor.example.com/v2/token/${secret(word(5))}/rotate`],
    [id(17), MSG_2, "client", "GET", `https://api.example.com/oauth/client_secret/${secret(word(7))}`],
    [id(20), MSG_2, "keyed", "GET", `https://api.example.com/v1/key/${s(8)}%2F${s(8)}%2B${s(4)}%3D/items`],
    [id(22), MSG_2, "hook", "POST", `https://hooks.slack.com/${entropic()}/B${s(10)}/${s()}`],
  ],
  ui_policies: [[id(26), "incident", `Ask for a reason, u_token=${s()} for the vendor`, "1", "1", "1", "1", "0", "100", "global"]],
  ui_policy_actions: [[id(27), id(26), "incident", "u_vendor", "true", "true", "ignore"]],
  data_policies: [[id(28), "incident", `Vendor import (password: "${s()}")`, "1", "0", "global"]],
  data_policy_rules: [[id(29), id(28), "incident", "u_vendor", "true", "ignore"]],
  acls: [[id(30), "incident.u_vendor", "write", "record", "1", "1", "global"]],
  db_view_tables: [["j2", "v1", "t_task", "tsk", "200", `tsk_u_token LIKE '${s()}%' AND tsk_u_api_key NOT IN ('${s()}', '${s()}')`, "1"]],
};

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
      ...FIX_ROWS.fields,
    ],
    overrides: [
      ["incident", "u_vendor", "task", "1", `u_password=${secret(token(15))}`, "0", "0", "0", "0", "1", `u_password=${secret(token(15))}^sys_id=${GUID}`],
      ...FIX_ROWS.overrides,
    ],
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
      ...FIX_ROWS.business_rules,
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
      ...FIX_ROWS.ui_actions,
    ],
    flows: [[FLOW, "Order flow", "flow", "published", "1", "global", "system", "2026-01-02 03:04:05"]],
    flow_triggers: [
      [id(6), FLOW, "record_update", id(7), JSON.stringify({ table: "incident", condition: `u_token=${secret(token(16))}^ORsys_id=${GUID}` })],
      ...FIX_ROWS.flow_triggers,
    ],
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
      ...FIX_ROWS.rest_functions,
    ],
    ui_policies: FIX_ROWS.ui_policies,
    ui_policy_actions: FIX_ROWS.ui_policy_actions,
    data_policies: FIX_ROWS.data_policies,
    data_policy_rules: FIX_ROWS.data_policy_rules,
    acls: FIX_ROWS.acls,
    db_views: [["v1", "u_incident_view", "Incident view", "global"]],
    db_view_tables: [["j1", "v1", "t_inc", "inc", "100", `inc_u_token='${secret(token(12))}'`, "0"], ...FIX_ROWS.db_view_tables],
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
    await kb("field", "incident.u_vault"),
    await kb("table", "incident", "--part", "policies"),
  ];
  for (const out of shown) {
    assert.equal(out.exit, 0, out.stdout);
    assert.deepEqual(leaks(out.stdout), [], out.stdout);
    assert.doesNotMatch(out.stdout, /built before the current masking/, "a current build gets no warning");
  }
  const [, chat, vendor, flow, card, all, view, fieldView, grep, vault, policies] = shown.map((out) => out.stdout);
  // B-636: a policy's description is free text, masked where it is stored; its target and flags stay.
  assert.ok(policies.includes(`Ask for a reason, u_token=${M}`), policies);
  assert.ok(policies.includes(`Vendor import (password: "${M}")`), policies);
  assert.match(policies, /- u_vendor: mandatory, visible\n/);
  // The comparison's literal is masked; the ternary's branches after it stay.
  assert.ok(grep.includes(`javascript:current.u_api_key == "${M}" ? "${M}" : "${M}"`), grep);
  assert.match(chat, new RegExp(`endpoint https://hooks\\.slack\\.com/services/${escape(M)} · `));
  // B-240: a 32-hex segment off the instance is a key as far as anyone can tell.
  assert.ok(vendor.includes(`endpoint https://${M}@api.vendor.example.com:8443/v2/orders/${M}?api_key=${M}&page=${M} · `), vendor);
  assert.ok(vendor.includes("${base_url}/v1/items/${sys_id}?page=${page}"), "placeholders stay");
  assert.ok(flow.includes(`condition: u_token=${M}^ORsys_id=${GUID}`), flow);
  for (const page of [card, all, fieldView]) assert.ok(page.includes(`u_password=${M}^sys_id=${GUID}`), page);
  assert.ok(view.includes(`inc_u_token='${M}'`), view);
  for (const kept of [`assigned_to=${SYS_ID}`, `^active=true`, `u_checksum=${HASH}`, `sys_id=${GUID}`, "${base_url}/v1/items/${sys_id}?page=${page}"]) {
    assert.ok(grep.includes(kept), kept);
  }
  // FIX-002: every operator of a term, literals compared first, getters, `${…}` schemes, short path values; the query's skeleton stays.
  assert.ok(flow.includes(`condition: u_tokenIN${M},${M},${M}^ORu_secretENDSWITH${M}^ORsys_id=${GUID}`), flow);
  assert.ok(vendor.includes(`| rotate | POST | ${PROTOCOL}://${M}@api.vendor.example.com/v2/token/${M}/rotate |`), vendor);
  assert.ok(vendor.includes(`| client | GET | https://api.example.com/oauth/client_secret/${M} |`), vendor);
  for (const page of [card, all, vault]) assert.ok(page.includes(`u_tokenLIKE${M}^u_api_keyIN${M},${M}^sys_id=${GUID}`), page);
  assert.ok(view.includes(`tsk_u_token LIKE '${M}' AND tsk_u_api_key NOT IN ('${M}', '${M}')`), view);
  for (const masked of [
    `u_tokenSTARTSWITH${M}^u_api_keyNOT IN${M},${M}^ORu_password>=${M}^sys_id=${GUID}`,
    `'${M}' == current.u_token || gs.getProperty('x_acme.api_key', '') != '${M}' || current.u_url == '${M}'`,
    `javascript:'${M}' == gs.getProperty('x_acme.api_key', '') ? '${M}' : '${M}'`,
    `javascript:"${M}" + "${M}" + "${M}"`,
    `new GlideRecord('${M}').addEncodedQuery('${M}') && gr.addQuery('u_token', '${M}', '${M}')`,
    `javascript:'${M}'`,
    `gr.addEncodedQuery('${M}') && gs.setProperty('x_acme.api_key', '${M}', '${M}')`,
    `/['${M}'u_tokenLIKE${M}'${M}'u_password'${M}'${M}'${M}'${M}'${M}'${M}'${M}`,
    `gs.addInfoMessage("${M}"); gr.addEncodedQuery("${M}"); current.u_token == '${M}'`,
    `javascript:var m = "${M}"; var q = "${M}"; current.u_token == '${M}'`,
    `if (ok) /['${M}'${M}'${M}'u_api_keyLIKE${M}'${M}'; // gr.addEncodedQuery("${M}")`,
    `/* "${M}" */ x = 1; ${PROTOCOL}://h.example.com/key/${M} == '${M}' // filter: active=true^u_token='${M}'`,
  ]) {
    assert.ok(grep.includes(masked), masked);
  }
  assert.ok(vendor.includes(`| keyed | GET | https://api.example.com/v1/key/${M}/items |`), vendor);
  assert.ok(vendor.includes(`| hook | POST | https://hooks.slack.com/${M}/${M} |`), vendor);

  // What is stored is masked already: masking it again changes nothing, so kb shows what the files hold.
  const checked = new Set();
  const freeText = new Set(["text", "query", "url", "trigger"]);
  for (const [file, columns] of Object.entries(STORED_RULES)) {
    for (const row of readTsv("dev", file, dataDir(env))) {
      for (const [column, rule] of Object.entries(columns)) {
        if (!row[column]) continue;
        assert.equal(maskColumn(rule, row[column]), row[column], `${file}.tsv ${column}: ${row[column]}`);
        if (freeText.has(rule)) checked.add(`${file}.tsv`);
      }
    }
  }
  // raw/ keeps the rows as the page scripts read them, in their dataset's field order and without a header.
  for (const spec of DATASETS) {
    const file = path.join(build.dir, RAW_DIR, `${spec.file}.tsv`);
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, "utf8").split("\n").filter(Boolean)) {
      const cells = line.split("\t").map(unescapeTsv);
      for (const [column, rule] of Object.entries(spec.kinds)) {
        const cell = cells[spec.fields.indexOf(column)];
        if (!cell) continue;
        const [stored, again] = rule === "trigger" ? [JSON.parse(cell).condition, "query"] : [cell, rule];
        assert.equal(maskColumn(again, stored), stored, `raw/${spec.file}.tsv ${column}: ${stored}`);
        if (freeText.has(rule)) checked.add(`raw/${spec.file}.tsv`);
      }
    }
  }
  const masked = [
    "business_rules",
    "data_policies",
    "db_view_tables",
    "fields",
    "flow_triggers",
    "overrides",
    "rest_functions",
    "rest_messages",
    "ui_actions",
    "ui_policies",
  ];
  assert.deepEqual([...checked].sort(), [...masked.map((f) => `${f}.tsv`), ...masked.map((f) => `raw/${f}.tsv`)].sort());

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
      ["field", "incident.u_vault"],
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

// FIX-248: a line that names a secret has every literal on it masked; a neighbour line that names none prints as before.
test("a script line that names a secret has every literal on it masked, in the journal, a condition and a log line", () => {
  const V = "Zq7vK2mQx9";
  const NEIGHBOUR = "gs.info('incident list');";
  const forms = {
    "R3 (^= in an encoded query)": `gr.addEncodedQuery("u_token^='${V}'"); token ^= '${V}';`,
    "R4 (JSON \\u escape)": `var q = "token \\u002b= '${V}'";`,
    "R5 (comment after new)": `var token = new /* c */ String('${V}');`,
    "R6 (regular expression)": `var re = /token\\+='${V}'/;`,
    "S2 (stray sign past 256 KB)": "x = 1;\n".repeat(40000) + `token = a b @ ${V}`,
    "S4 CONTAINS": `u_tokenCONTAINS${V}^active=true`,
    "S4 DOES NOT CONTAIN": `u_tokenDOES NOT CONTAIN${V}`,
    "S4 SAMEAS": `u_api_keySAMEAS${V}`,
    "S4 NSAMEAS": `u_passwordNSAMEAS${V}^state=1`,
    "S4 in a log line": `query: u_tokenCONTAINS${V} done`,
    "S4 in a JSON string": `{"q":"u_tokenCONTAINS${V}^active=true"}`,
    "S4 DOES NOT CONTAIN in a JSON string": `{"q":"u_tokenDOES NOT CONTAIN${V}"}`,
    "S7 digits after a masked value": `password=${V}A pwd12345: ${V}B`,
    "S7 white space before the colon": `token   : ${V}`,
    "S7 four closers": `token"]]]]]: ${V}`,
    "S7 JSON key behind brackets": `{"token")))))  : "${V}"}`,
    "a type name as the value": `password = 'string'; var token = 'object';`,
    "a function body in a branch": `var token = x ? function(){ return "${V}"; } : y;`,
    "a quote in a comment in a branch": `var token = x ? y /* " */ : "${V}"`,
    "a bracket-indexed name": `x["token"] = a ? b : "${V}"`,
  };
  for (const [name, form] of Object.entries(forms)) {
    const text = `${form}\n${NEIGHBOUR}`;
    const readings = {
      journal: maskJournalLine({ kind: "started", script: text }).script,
      condition: maskText(text),
      log: maskLogLine(text).value,
    };
    for (const [reading, out] of Object.entries(readings)) {
      assert.ok(!out.includes(V), `${name} shows its value in the ${reading} reading: ${out.slice(-120)}`);
      assert.ok(!/['"]string['"]|['"]object['"]/.test(out), `${name}: a type name shows in the ${reading} reading`);
      if (reading === "journal" && /^(S[47]|a quote in a comment)/.test(name)) continue;
      assert.ok(out.endsWith(`\n${NEIGHBOUR}`), `${name}: the neighbour line changed in the ${reading} reading: ${out.slice(-80)}`);
    }
  }
});

test("the value after a word operator on a secret's field is masked after white space, through escapes and past 4,096 characters, and a neighbour that names no secret stays (FIX-248)", () => {
  const V = "Zq7vK2mQx9";
  const NEIGHBOUR = "state=1^active=true";
  const forms = [
    `u_tokenCONTAINS ${V}`,
    `u_tokenCONTAINS\t${V}`,
    `u_tokenSAMEAS ${V}`,
    `u_tokenDOES NOT CONTAIN ${V}`,
    `u_tokenNSAMEAS  ${V}`,
    `active=true^u_tokenCONTAINS ${V}`,
    `u_tokenSTARTSWITH ${V}`,
    `u_tokenENDSWITH ${V}`,
    `u_tokenLIKE ${V}`,
    `u_secretNSAMEAS\\u0041${V}^a=1`,
    `u_tokenCONTAINS ${V}\\"x^a=1`,
    `u_tokenCONTAINS${"a".repeat(5000)}${V}^x=1`,
    `{"q":"u_tokenCONTAINS ${V}^active=true"}`,
  ];
  for (const form of forms) {
    const readings = { condition: maskText(form), query: maskText(form, "query"), log: maskLogLine(form).value };
    for (const [reading, out] of Object.entries(readings)) {
      assert.ok(!out.includes(V) && !out.includes("aaaaaaaaaa"), `${reading} shows a value: ${form.slice(0, 40)} -> ${out.slice(0, 80)}`);
    }
    assert.equal(maskText(NEIGHBOUR), NEIGHBOUR);
    assert.equal(maskText(`u_stateCONTAINS ${V}`), `u_stateCONTAINS ${V}`, "a field that names no secret stays");
  }
});

test("version 20 hides on stray-quote text what version 19 hid, and a name written with a JSON escape names the line (FIX-248)", () => {
  const text = `this.secret=x + (a.b != null && typeof x === 'striaL") : 'a1ec2899dbe4c9ad8f' : 'qzvabnejtknw');ng' ? opts.value ? fn("Zq7apyfx8J`;
  for (const value of ["a1ec2899dbe4c9ad8f", "qzvabnejtknw", "Zq7apyfx8J"]) {
    assert.ok(!maskText(text).includes(value), `condition shows ${value}`);
    assert.ok(!maskLogLine(text).value.includes(value), `log line shows ${value}`);
  }
  assert.ok(!maskAsVersion19(text, "text").includes("qzvabnejtknw"));
  const V = "Zq7vK2mQx9";
  for (const out of [
    maskJournalLine({ kind: "started", script: `p\\u0061ssword = '${V}'\ngs.info('incident list');` }).script,
    maskText(`p\\u0061ssword = '${V}'`),
    maskLogLine(`p\\u0061ssword = '${V}'`).value,
  ])
    assert.ok(!out.includes(V), out);
});

test("an object key stays readable on a line that names a secret, every value is masked, and a bracket-led script stays parseable (FIX-248)", () => {
  const V = "Zq7vK2mQx9";
  const marker = `{"password":"${V}","rows":[`;
  assert.equal(maskText(marker), `{"password":"${MARKER}","rows":[`);
  assert.equal(maskLogLine(marker).value, `{"password":"${MARKER}","rows":[`);
  assert.equal(maskText(`{"password":"${V}","n":1}`), `{"password":"${MARKER}","n":1}`);
  assert.equal(maskText(`{"token":"${V}","user":"bob"}`), `{"token":"${MARKER}","user":"${MARKER}"}`);
  assert.ok(!maskText(`token = x ? y, "a" : "${V}"`).includes(V));
  const script = maskJournalLine({ kind: "started", script: "var o = [{ hasPassword: !!('a'), n: rowTotal }];\nreturn o;" }).script;
  assert.ok(script.includes("hasPassword") && script.includes("rowTotal"), script);
  assert.equal(maskText(`{"user":"bob","n":1}`), `{"user":"bob","n":1}`);
});
