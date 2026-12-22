// Masking v2 (src/mask/, B-240): the credential formats, the credential sinks of Glide, connection
// strings and presigned URLs in every place text is stored or shown; the 32-hex rule of URLs; code
// through the parser; and that src/mask/ is a leaf. The rest of the masking is in masking.test.js.
//
// No committed file holds a real-looking token: every sample is built at run time from a seeded generator.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "../vendor/acorn/acorn.mjs";
import { MARKER, maskColumn, maskLogLine, maskResultString, maskScript, maskSource } from "../build/mask/index.js";
import { redactRun } from "../build/redact.js";
import { REPO_ROOT } from "../scripts/review-gate.mjs";
import { importsOf } from "./support/imports.mjs";
import { maskAsVersion22, maskAsVersion24, maskText, readingsOf } from "../build/mask/text.js";
import { maskLine } from "../build/history.js";
import { maskShown } from "../build/history-view.js";
import { bracedAndCookieForms, narrowedShapes, showing } from "./support/mask-corpus.mjs";

const M = MARKER;

// --- samples --------------------------------------------------------------------------------------

let state = 240;
const next = () => {
  state = (Math.imul(state, 1103515245) + 12345) >>> 0;
  return (state >>> 16) / 65536;
};
const chars = (alphabet, n) => Array.from({ length: n }, () => alphabet[Math.floor(next() * alphabet.length)]).join("");
const ALNUM = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
const key = (n) => `Zq7${chars(ALNUM, n - 3)}`;
const hex = (n) => chars("0123456789abcdef", n);
/** A value as a person picks one: letters, digits and signs, no shape of its own. */
const password = () => `Zq7!${chars(ALNUM, 8)}-x`;

const SYS_ID = hex(32);
const GUID = `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`;

/** A format: the text before the credential, the credential, the text after it. Prefixes are split so that no line looks like a token. */
const FORMATS = {
  "AWS access key": ["", `${["AK", "IA"].join("")}${chars("ABCDEFGH234567", 16)}`, ""],
  "AWS SigV4 header": ["", `AWS4-HMAC-SHA256 Credential=${key(20)}/20260101/eu-west-1/s3/aws4_request, SignedHeaders=host, Signature=${hex(64)}`, ""],
  "Slack token": ["", `${["xo", "xb-"].join("")}${chars("0123456789", 12)}-${key(24)}`, ""],
  "Stripe key": ["", `${["sk", "live", ""].join("_")}${key(24)}`, ""],
  "Stripe webhook secret": ["", `${["wh", "sec_"].join("")}${key(32)}`, ""],
  "GitHub token": ["", `${["gh", "p_"].join("")}${key(36)}`, ""],
  "sk- key": ["", `${["s", "k-"].join("")}${key(40)}`, ""],
  "Google API key": ["", `${["AI", "za"].join("")}${key(35)}`, ""],
  "Google OAuth token": ["", `${["ya", "29."].join("")}${key(60)}`, ""],
  "Google client secret": ["", `${["GOC", "SPX-"].join("")}${key(28)}`, ""],
  "SendGrid key": ["", `SG.${key(22)}.${key(43)}`, ""],
  "Azure account key": ["", `${key(76)}${["+A", "St"].join("")}${chars(ALNUM, 6)}==`, ""],
  "Azure client secret": ["", `${chars(ALNUM, 3)}8Q~${key(34)}`, ""],
  "Azure SAS token": ["", `SharedAccessSignature sr=h.example.com&sig=${key(40)}%3D&se=1790000000&skn=app`, ""],
  "SAS URL": ["https://a.blob.core.windows.net/c/b?sv=2020-01-01&sig=", `${key(43)}%3D`, "&se=2026-01-01"],
  IFTTT: ["https://maker.ifttt.com/use/", key(22), ""],
  "IFTTT trigger": ["https://maker.ifttt.com/trigger/door_open/with/key/", key(22), ""],
  "Java session id": ["JSESSIONID=", hex(32).toUpperCase(), ""],
  "platform session": ["glide_user_session=", key(60), ""],
  "session token": ["var g_ck = '", hex(72), "'"],
  "Authorization: Bearer": ["Authorization: Bearer ", key(24), ""],
  "Authorization: a scheme of its own": ["Authorization: Token ", key(24), ""],
  "API key header": ["X-Api-Key: ", key(24), ""],
  "Cookie header": ["Cookie: sid=", key(24), "; lang=en"],
  "Cookie header, a quoted value": ['Set-Cookie: sid="', `${key(12)} ${key(12)}`, '"; Path=/'],
  "Authorization: Digest": ["Authorization: Digest ", `username="svc", realm="r", response="${hex(32)}"`, ""],
  "SQL Server connection": ["Server=db1;Database=x;User Id=svc;Password=", `${password()} and more`, ";Encrypt=true"],
  "storage connection": ["DefaultEndpointsProtocol=https;AccountName=x;AccountKey=", `${key(86)}==`, ";EndpointSuffix=core.windows.net"],
  "service bus connection": ["Endpoint=sb://x.servicebus.windows.net/;SharedAccessKeyName=Root;SharedAccessKey=", `${key(43)}=`, ""],
  "libpq connection": ["host=db user=svc password=", password(), " dbname=x"],
  "database URL": ["postgres://svc:", key(14), "@db.example.com/x"],
  "JDBC SQL Server": ["jdbc:sqlserver://h:1433;databaseName=x;user=svc;password=", password(), ";"],
  "JDBC Oracle": ["jdbc:oracle:thin:svc/", password(), "@//h:1521/x"],
  "S3 presigned URL": ["https://b.s3.amazonaws.com/k?X-Amz-Expires=60&X-Amz-Signature=", hex(64), ""],
  "GCS signed URL": ["https://storage.googleapis.com/b/o?X-Goog-Expires=60&X-Goog-Signature=", hex(64), ""],
  "CloudFront signed URL": ["https://d1.cloudfront.net/x?Expires=1790000000&Signature=", key(60), "&Key-Pair-Id=K1"],
  "32-hex key in a URL": ["https://api.example.com/v1/", hex(32), "/items"],
  "32-hex key before an extension": ["https://api.example.com/v1/", hex(32), ".json"],
  "32-hex key before an action": ["https://api.example.com/v1/", hex(32), ":run"],
  "32-hex key behind an encoded slash": ["https://api.example.com/v1/a%2F", hex(32), "/items"],
  "32-hex parameter of another host": ["https://api.example.com/data?appid=", hex(32), ""],
};

/** A sink: the code before the credential's literal, its quote, and the code after it. */
const SINKS = {
  setBasicAuth: ['r.setBasicAuth("svc", "', '");'],
  "setBasicAuth, joined": ['r.setBasicAuth("svc", "a1" + "', '");'],
  "setRequestHeader Authorization": ['r.setRequestHeader("Authorization", "', '");'],
  "setRequestHeader X-API-Key": ["r.setRequestHeader('X-API-Key', '", "');"],
  "setRequestHeader, encoded": ['r.setRequestHeader("Authorization", "a1" + GlideStringUtil.base64Encode("', '"));'],
  "setRequestHeader, a vendor's header": ['r.setRequestHeader("x-functions-key", "', '");'],
  "setBasicAuth, encoded": ['r.setBasicAuth("svc", atob("', '"));'],
  setStringParameter: ['r.setStringParameter("password", "', '");'],
  setStringParameterNoEscape: ['r.setStringParameterNoEscape("api_key", "', '");'],
  setValue: ['current.setValue("u_password", "', '");'],
  "gs.setProperty": ['gs.setProperty("x_acme.api_key", "', '");'],
  "GlideEncrypter.encrypt": ['new GlideEncrypter().encrypt("', '");'],
};

/** Every way text is masked: the kinds of a stored column, a run's result and its log lines, and code (as a string and as a comment). */
const inCode = (text) => {
  const masked = maskSource(`var line = ${JSON.stringify(text)};\n// ${text}\n/* ${text} */`);
  assert.equal(masked.ok, true, masked.reason);
  return masked.value;
};
const PLACES = {
  ...Object.fromEntries(
    ["id", "name", "flag", "number", "date", "text", "query", "url", "code"].map((kind) => [`${kind} column`, (text) => maskColumn(kind, text)]),
  ),
  "code column": (text) => maskColumn("code", `var line = ${JSON.stringify(text)};`),
  result: (text) => maskResultString(text).value,
  "result object": (text) => JSON.stringify(redactRun({ returned: true, result: { note: [text] }, logs: [] }).result),
  "log line": (text) => maskLogLine(text).value,
  "code's string and comments": inCode,
};

/** The parts of 6 characters of `secret` that `text` shows. */
const shown = (secret, text) => Array.from({ length: Math.max(1, secret.length - 5) }, (_, i) => secret.slice(i, i + 6)).filter((part) => text.includes(part));

test("B-240 AC1: each format is masked whole in every column kind, run result, log line and in code; what stands around it stays", () => {
  for (const [name, [before, secret, after]] of Object.entries(FORMATS)) {
    for (const [place, mask] of Object.entries(PLACES)) {
      const masked = mask(before + secret + after);
      assert.deepEqual(shown(secret, masked), [], `${name} in ${place}: ${masked}`);
      assert.ok(masked.includes(M), `${name} in ${place}`);
    }
    // In a result nothing but the credential goes.
    const { value, count } = maskResultString(before + secret + after);
    assert.ok(count >= 1, name);
    if (!/SAS token|SigV4|Authorization: Bearer|Cookie|Digest|database URL/.test(name)) assert.equal(value, `${before}${M}${after}`, name);
  }
});

test("B-240 AC1, AC2: each sink masks its credential argument in every place, and nothing else of the call", () => {
  for (const [name, [before, after]] of Object.entries(SINKS)) {
    const secret = password();
    const call = before + secret + after;
    // A call that names a secret has every literal on its line masked, the user of setBasicAuth too (FIX-248).
    const kept = `${before.replace('"a1"', `"${M}"`)}${M}${after}`;
    const want = kept.replace('"svc"', `"${M}"`);
    for (const [place, mask] of Object.entries(PLACES)) assert.deepEqual(shown(secret, mask(call)), [], `${name} in ${place}: ${mask(call)}`);
    assert.equal(maskColumn("text", call), want, `${name}: a condition`);
    assert.equal(maskLogLine(call).value, want, `${name}: a log line`);
    assert.equal(maskResultString(call).value, kept, `${name}: a result`);
    const source = maskSource(call);
    assert.deepEqual([source.ok, source.value], [true, kept], `${name}: a script`);
  }
  // The user of setBasicAuth stays where the call is JSON text in a string.
  const secret = password();
  const json = JSON.stringify({ script: `r.setBasicAuth("svc", "${secret}");` });
  for (const mask of [maskLogLine, maskResultString]) {
    const { value } = mask(json);
    assert.ok(value.includes("svc") && !value.includes(secret), value);
  }
  // A result's member named as a credential header or a session hides its value.
  const { result } = redactRun({
    returned: true,
    result: { Authorization: `Custom ${secret}`, Cookie: `a=${secret}`, authorization: { roles: ["admin"] } },
    logs: [],
  });
  assert.deepEqual(result, { Authorization: M, Cookie: M, authorization: { roles: ["admin"] } });
});

test("B-240 AC1: a format never takes away the name of the secret after it, whatever stands between the two", () => {
  const places = Object.entries(PLACES).filter(([place]) => /^(?:text|query|url) column$|^log line$|^code/.test(place));
  const separators = ["; ", ";", " ", ", ", "\t", "^", "|", "&", " and ", "^OR"];
  const value = `${password()} 9k ${password()}`;
  const seconds = {
    "a quoted pair": ['password="', value, '"'],
    "a JSON member": ['{"api_key": "', value, '"}'],
    "a scheme": ["Authorization: Bearer ", key(12), ""],
  };
  for (const [name, parts] of Object.entries(FORMATS)) {
    // The sample ends open: what follows it is inside its last literal or URL.
    if (name === "session token") continue;
    for (const separator of separators) {
      for (const [second, [before, secret, after]] of Object.entries(seconds)) {
        // `ORAuthorization` is another name.
        if (separator === "^OR" && second === "a scheme") continue;
        const text = parts.join("") + separator + before + secret + after;
        for (const [place, mask] of places) {
          const masked = mask(text);
          const where = `${name}, ${JSON.stringify(separator)}, ${second} in ${place}: ${masked}`;
          assert.deepEqual(shown(parts[1], masked), [], where);
          assert.deepEqual(shown(secret, masked), [], where);
        }
      }
    }
  }
});

test("B-240 AC1: an unquoted credential after a header's name goes whole, its scheme, parameters and cookies with it", () => {
  const token = key(24);
  const signature = hex(64);
  const authorization = {
    [`Bearer ${token}`]: [token],
    [`Basic ${token}==`]: [token],
    [`Token ${token}`]: [token],
    [`Custom ${token}`]: [token],
    [`Digest username="svc", realm="r", response="${token}"`]: [token],
    [`Digest username="svc" response="${token}"`]: [token],
    [`AWS4-HMAC-SHA256 Credential=${token}/20260101/eu/s3/aws4_request, SignedHeaders=host;x-amz-date, Signature=${signature}`]: [token, signature],
  };
  const cookie = {
    [`sid=abc; s=${token}`]: [token],
    [`lang=en; prefs=a,b; sid=${token}`]: [token],
    [`lang=en; Expires=Wed, 21 Oct 2026 07:28:00 GMT, sid=${token}; Path=/`]: [token],
    [`lang=en; Expires=Wednesday, 1-Oct-26 07:28:00 GMT; sid=${token}`]: [token],
    [`flag; sid=${token}`]: [token],
  };
  const headers = { Authorization: authorization, "Proxy-Authorization": authorization, Cookie: cookie, "Set-Cookie": cookie };
  const pairs = [
    (name, value) => `${name}: ${value}`,
    (name, value) => `headers: {"${name}": ${value}}`,
    (name, value) => `{'${name}': ${value}}`,
    (name, value) => `{\\"${name}\\": ${value}}`,
    (name, value) => `{${name}=[${value}]}`,
    (name, value) => `{"${name}": [${value}]}`,
  ];
  const calls = [
    (name, value) => `r.setRequestHeader('${name}', ${value})`,
    (name, value) => `m.put("${name}", ${value})`,
    (name, value) => `getHeader('${name}') = ${value}`,
    (name, value) => `r.setRequestHeader('${name}', {wrap(/${value}`,
  ];
  for (const [name, values] of Object.entries(headers)) {
    for (const [value, secrets] of Object.entries(values)) {
      for (const wrap of [...pairs, ...calls]) {
        const text = wrap(name, value);
        for (const [place, mask] of Object.entries(PLACES)) {
          // A call in a result, a name or a label is read for its literals only.
          if ((calls.includes(wrap) || value.includes('svc" response')) && !/^(?:text|query|url) column|^log|^code/.test(place)) continue;
          const masked = mask(text);
          for (const secret of secrets) assert.deepEqual(shown(secret, masked), [], `${place}: ${text} -> ${masked}`);
        }
      }
    }
  }
  // A name glued to a credential keeps the value after it hidden, and an address after one is an address of its own.
  const value = `${password()} 9k ${password()}`;
  assert.deepEqual(shown(value, maskColumn("text", `"Authorization": Bearer ${token}/password="${value}"`)), []);
  for (const glue of "/.-_+") {
    const term = maskColumn("query", `u_header=Bearer ${token}${glue}u_password = "${value}"`);
    assert.deepEqual([...shown(value, term), ...shown(token, term)], [], term);
  }
  assert.equal(
    maskResultString(`sent Bearer ${token}|https://hooks.slack.com/services/T1/B2/${token}`).value,
    `sent ${M}|https://hooks.slack.com/services/${M}`,
  );
  // A scheme's word in prose takes no more than the word.
  assert.equal(maskColumn("text", "password: Basic information about it"), `password: ${M} information about it`);
  assert.equal(maskColumn("text", "Cookie: settings, then more"), "Cookie: settings, then more");
});

test("B-240: a cookie header's value ends where the header does: code, the next header and other fields are no part of it", () => {
  const token = key(24);
  // Code that names a variable `cookie` is none: the journal keeps what ran.
  for (const script of [
    "var cookie = name; count=5; gr.query();",
    "cookie = name;\nvalue=jar[name];\ngr.deleteRecord();\ntotal=3;",
    "var cookie=c;r=gr.deleteMultiple();n=1;gs.print(n);",
    "var jar = { cookie: name };\ncount=5;\ngr.deleteRecord();",
  ]) {
    assert.equal(maskScript(script).value, script);
    assert.equal(maskLogLine(script).value, script);
    assert.equal(maskResultString(script).value, script);
  }
  // Escaped text in JSON stays JSON, and the next line of it stays.
  const inner = JSON.stringify({ header: `Cookie: sid=abc; s=${token}`, next: "kept" });
  const json = JSON.stringify({ inner, lines: `Cookie: sid=${token}\nHost: x.example.com` });
  for (const { value } of [maskLogLine(json), maskResultString(json)]) {
    const read = JSON.parse(value);
    assert.deepEqual(JSON.parse(read.inner), { header: `Cookie: ${M}`, next: "kept" });
    assert.equal(read.lines, `Cookie: ${M}\nHost: x.example.com`);
  }
  for (const name of ["AWS SigV4 header", "Azure SAS token", "S3 presigned URL", "GCS signed URL", "Authorization: a scheme of its own", "session token"]) {
    const text = JSON.stringify({ inner: JSON.stringify({ a: FORMATS[name].join(""), next: "kept" }) });
    // A line that names a secret has every value literal on it masked whole (FIX-248): the object stays JSON, its key stays, and the value is the JSON with the next field or masked whole.
    for (const { value } of [maskLogLine(text), maskResultString(text)]) {
      const read = JSON.parse(value);
      assert.ok("inner" in read, value);
      if (read.inner !== M) assert.equal(JSON.parse(read.inner).next, "kept", `${name}: ${value}`);
    }
  }
  const line = "Cookie: sid=abc; lang=en, status=500, durationMs=12, user=svc.bob";
  assert.equal(maskLogLine(line).value, `Cookie: ${M}, status=500, durationMs=12, user=svc.bob`);
  for (const [place, mask] of Object.entries(PLACES)) {
    for (const text of [
      `Set-Cookie: a=b; Path=/,Set-Cookie: sid=${token}; Path=/`,
      `Set-Cookie: a=b; Path=/, Set-Cookie: sid=${token}; Path=/`,
      `Set-Cookie: a=b; Path=/; HttpOnly,Server=db1;User Id=svc;Password=${token}`,
      `Cookie: a=b; c=d, host=db password=${token}`,
      `{"Cookie":sid=abc}{"Cookie":s=${token}}`,
    ])
      assert.deepEqual(shown(token, mask(text)), [], `${place}: ${text} -> ${mask(text)}`);
  }
  for (const mask of [(text) => maskColumn("text", text), (text) => maskLogLine(text).value]) {
    const text = `"Cookie": a=b; password IN x1,${token}`;
    assert.deepEqual(shown(token, mask(text)), [], mask(text));
  }
});

test("B-240 AC1: what looks like a credential and is none stays in every place", () => {
  const stays = [
    `https://dev1.service-now.com/api/now/table/incident/${SYS_ID}`,
    `https://dev1.service-now.com/api/now/v2/table/incident/${SYS_ID}`,
    `https://dev1.service-now.com/incident.do?sys_id=${SYS_ID}`,
    SYS_ID,
    GUID,
    `https://api.example.com/v1/${GUID}/items`,
    "${token}",
    "https://${host}/x/${id}",
    "token_type",
    "password_needs_reset",
    // Lists of names.
    "glide_user, sys_user_has_role",
    "Authorization, x_acme_order_2_lines",
    "X-Api-Key, x_acme_order_2_lines",
  ];
  // A bare hash is no URL, and a URL column drops every parameter's value (OD-21 P9), so these are not read there.
  const notInUrl = [hex(40), hex(64), hex(128), "token_type=bearer", "password_needs_reset=true^active=true", "Enter your password", "key-value"];
  for (const [place, mask] of Object.entries(PLACES)) {
    for (const text of [...stays, ...(place === "url column" ? [] : notInUrl)])
      assert.doesNotMatch(mask(text), /REDACTED/, `${text} in ${place}: ${mask(text)}`);
  }
  // A label that starts as a credential's scheme does; a credential of that scheme is one there too.
  for (const label of ["Basic Information", "Basic auth", "Bearer token", "Basic information for the vendor"]) assert.equal(maskColumn("name", label), label);
  assert.equal(maskColumn("name", `Basic ${Buffer.from(`svc:${password()}`).toString("base64")}`), M);
});

test("B-240: a name column keeps a `name=value` pair that a text column masks, and what is masked masks to itself", () => {
  const pair = `u_password=${password()}`;
  assert.equal(maskColumn("name", pair), pair);
  assert.equal(maskColumn("text", pair), `u_password=${M}`);
  const samples = [...Object.values(FORMATS).map((parts) => parts.join("")), ...Object.values(SINKS).map(([before, after]) => before + password() + after)];
  for (const text of samples) {
    for (const [place, mask] of Object.entries(PLACES)) {
      if (place.startsWith("code") || place === "result object") continue;
      assert.equal(mask(mask(text)), mask(text), `${place}: ${text}`);
    }
  }
});

// --- the 32-hex rule ---------------------------------------------------------------------------

test("B-240: a 32-hex URL segment is a sys_id on the instance's own host and after a table; anywhere else it is masked", () => {
  const host = "dev1.service-now.com";
  const own = `https://${host}/x_acme_app/record/${SYS_ID}/view`;
  for (const mask of [
    (text, context) => maskColumn("url", text, context),
    (text, context) => maskLogLine(text, context).value,
    (text, context) => maskResultString(text, context).value,
  ]) {
    assert.equal(mask(own, { host }), own);
    assert.equal(mask(own, { host: "DEV1.service-now.com:443" }), own, "the port and the letter case say nothing");
    assert.equal(mask(own), own.replace(SYS_ID, M), "a host nobody named");
    for (const other of [
      `https://${host}.example.com/a/${SYS_ID}`,
      `https://api.example.com/${host}/${SYS_ID}`,
      `\${base_url}/a/${SYS_ID}`,
      `https://u@example.com/a/${SYS_ID}`,
    ]) {
      assert.doesNotMatch(mask(other, { host }), new RegExp(SYS_ID), other);
    }
    assert.equal(mask(`https://api.example.com/api/now/table/incident/${SYS_ID}/x`), `https://api.example.com/api/now/table/incident/${SYS_ID}/x`);
    assert.doesNotMatch(mask(`https://api.example.com/api/now/table/${SYS_ID}`), new RegExp(SYS_ID), "the table's own place holds no sys_id");
    assert.doesNotMatch(
      mask(`https://api.example.com/token/${SYS_ID}`, { host: "api.example.com" }),
      new RegExp(SYS_ID),
      "after a secret-named segment it is a value",
    );
  }
  // A run on the instance: its own URLs keep their sys_ids.
  const run = { returned: true, result: own, logs: [own] };
  assert.deepEqual(redactRun(run, { host }), { result: own, logs: [own], redactions: 0 });
  assert.equal(redactRun(run).redactions, 2);
});

// --- code --------------------------------------------------------------------------------------

const masked = (source, context) => {
  const out = maskSource(source, context);
  assert.equal(out.ok, true, `${out.reason}: ${source}`);
  return out.value;
};

test("B-240: in code a literal in a secret's place is masked; names, numbers and every other literal stay", () => {
  const S = password();
  for (const [source, want] of [
    [`var password = "${S}";`, `var password = "${M}";`],
    [`this.apiKey = '${S}' + suffix;`, `this.apiKey = '${M}' + suffix;`],
    [`var o = { client_secret: "${S}", name: "x" };`, `var o = { client_secret: "${M}", name: "x" };`],
    [`var o = { name: "Authorization", value: "${S}" };`, `var o = { name: "Authorization", value: "${M}" };`],
    [`headers["X-API-Key"] = "${S}";`, `headers["X-API-Key"] = "${M}";`],
    [`if (current.u_token == "${S}") gs.info("same");`, `if (current.u_token == "${M}") gs.info("same");`],
    [`if ("${S}" === gs.getProperty("x_acme.api_key")) go();`, `if ("${M}" === gs.getProperty("x_acme.api_key")) go();`],
    [`switch (token) { case "${S}": go("a"); }`, `switch (token) { case "${M}": go("a"); }`],
    [`function getPassword() { return "${S}"; }`, `function getPassword() { return "${M}"; }`],
    [`var X = { getToken: function () { return x ? "${S}" : y; } };`, `var X = { getToken: function () { return x ? "${M}" : y; } };`],
    [`var token = gs.getProperty("x_acme.token", "${S}");`, `var token = gs.getProperty("x_acme.token", "${M}");`],
    [`var password = gs.base64Decode("${S}");`, `var password = gs.base64Decode("${M}");`],
    [
      `r.setRequestHeader("Authorization", "Basic " + gs.base64Encode("svc:${S}"));`,
      `r.setRequestHeader("Authorization", "Basic " + gs.base64Encode("${M}"));`,
    ],
    [`var h = { name: "x-functions-key", value: "${S}" };`, `var h = { name: "x-functions-key", value: "${M}" };`],
    [`h["ocp-apim-subscription-key"] = "${S}";`, `h["ocp-apim-subscription-key"] = "${M}";`],
    [`var token = ["${S}", "b2"].join("");`, `var token = ["${M}", "${M}"].join("");`],
    [`gr.addQuery("u_token", "CONTAINS", "${S}");`, `gr.addQuery("u_token", "CONTAINS", "${M}");`],
    [`gr.addEncodedQuery("active=true^u_token=${S}^state=1");`, `gr.addEncodedQuery("active=true^u_token=${M}^state=1");`],
    [`var q = "active=true^u_tokenLIKE" + "${S}" + "^state=1";`, `var q = "active=true^u_tokenLIKE" + "${M}" + "^state=1";`],
    [`gs.info("user=" + u + " password=" + "${S}");`, `gs.info("user=" + u + " password=" + "${M}");`],
    [`// r.setBasicAuth("svc", "${S}");\ngo();`, `// r.setBasicAuth("${M}", "${M}");\ngo();`],
    // What stays.
    [`r.setRequestHeader("Authorization", "Bearer " + token);`],
    [`var token = gs.getProperty("x_acme.api.token");`],
    [`var password = ""; var pin = 1234; var secret = null;`],
    [`var modes = ["pass", "warn"]; var t = typeof token == "string";`],
    [`gr.addQuery("sys_id", "${SYS_ID}"); gs.info("Done: {0}", gr.getDisplayValue());`],
  ])
    assert.equal(masked(source), want ?? source);
});

test("B-240: a credential cut into joined literals, written with escapes or held by a regular expression is found", () => {
  const [, aws] = FORMATS["AWS access key"];
  assert.equal(masked(`var a = "${aws.slice(0, 7)}" + "${aws.slice(7)}";`), `var a = "${M}" + "${M}";`);
  assert.equal(masked(`var a = "${aws.slice(0, 7)}".concat('${aws.slice(7)}');`), `var a = "${M}".concat('${M}');`);
  const escaped = [...aws].map((c, i) => (i % 2 ? `\\x${c.charCodeAt(0).toString(16)}` : `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)).join("");
  assert.equal(masked(`var a = "key \\"${escaped}\\" \\u0041";`), `var a = "key \\"${M}\\" \\u0041";`, "the other escapes stay as they are written");
  assert.equal(masked(`var a = \`x \${y} ${aws}\n z\`;`), `var a = \`x \${y} ${M}\n z\`;`);
  assert.equal(masked(`if (/${aws}/i.test(x)) go();`), `if (/${M}/i.test(x)) go();`);
  assert.equal(masked(`if (/^[A-Za-z0-9_-]{8,}$/.test(password)) go();`), `if (/^[A-Za-z0-9_-]{8,}$/.test(password)) go();`);
});

test("B-240: masked code keeps its line count, whatever breaks its literals and comments hold", () => {
  const S = password();
  const breaks = { "line feed": "\n", "carriage return": "\r\n" };
  for (const [name, br] of Object.entries(breaks)) {
    for (const source of [
      `var password = "a${S}\\${br}b${S}\\${br}c";${br}go();`,
      `var password = \`${S}${br}${S}${br}\`;${br}go();`,
      `/*${br} password: ${S}${br}${br} token=${S}${br}*/${br}go();`,
      `// password: ${S}${br}go();`,
    ]) {
      const out = masked(source);
      assert.deepEqual(shown(S, out), [], `${name}: ${out}`);
      assert.equal(out.match(/\r\n|\n/g).length, source.match(/\r\n|\n/g).length, `${name}: ${JSON.stringify(out)}`);
      assert.equal(masked(out), out, name);
    }
  }
});

/** Every script of the tests' folders that parses as the platform runs one. */
const parses = (text) => {
  try {
    parse(text, { ecmaVersion: "latest", sourceType: "script", allowReturnOutsideFunction: true });
    return true;
  } catch {
    return false;
  }
};
const SCRIPTS = readdirSync(path.join(REPO_ROOT, "test"), { recursive: true })
  .map(String)
  .filter((name) => name.endsWith(".js") && !name.endsWith(".test.js"))
  .map((name) => ({ name, text: readFileSync(path.join(REPO_ROOT, "test", name), "utf8") }))
  .filter(({ text }) => parses(text));

test("B-240 AC2: every test script that parsed still parses, with the same tokens but for its literals, the same line count, and masks to itself", () => {
  assert.ok(SCRIPTS.length > 100, `${SCRIPTS.length} scripts`);
  const names = (text) => {
    const tokens = [];
    parse(text, { ecmaVersion: "latest", sourceType: "script", allowReturnOutsideFunction: true, onToken: tokens });
    return tokens.map(({ type, value }) => (type.label === "name" ? value : type.label));
  };
  for (const { name, text } of SCRIPTS) {
    const S = password();
    // The script as it is, and with a secret in a statement before it, in a comment and in a string.
    for (const source of [text, `var u_password = "${S}"; /* token: ${S} */\n${text}`]) {
      if (!parses(source)) continue;
      const out = masked(source);
      assert.deepEqual(shown(S, out), [], name);
      assert.deepEqual(names(out), names(source), name);
      assert.equal(out.split("\n").length, source.split("\n").length, name);
      assert.equal(masked(out), out, name);
    }
  }
});

test("B-240: the mask of a long joined text takes time in proportion to its length", () => {
  const joined = (n) => `var a = ${Array.from({ length: n }, (_, i) => `"password=${password()}; n${i} "`).join(" + ")};`;
  const time = (source) => {
    const start = process.hrtime.bigint();
    const out = masked(source);
    assert.ok(!out.includes("Zq7!"));
    return Number(process.hrtime.bigint() - start);
  };
  const [small, large] = [joined(250), joined(2000)];
  time(small);
  // 8 times the text: 64 times the work when each literal looks at every masked range. A busy machine slows one try, not each of them.
  const ratios = [];
  do ratios.push(time(large) / Math.min(time(small), time(small)));
  while (Math.min(...ratios) >= 30 && ratios.length < 8);
  assert.ok(Math.min(...ratios) < 30, `8 times the text took ${ratios.map((ratio) => ratio.toFixed(1)).join(", ")} times as long`);
});

test("B-240 AC2: source that does not parse is refused, with no part of it, and a code column holds a marker instead", () => {
  const S = password();
  const refused = [`var password = "${S}`, `var password = "${S}"; }`, `password = /${S}`, `\`${S}`, `/* ${S}`, `var a = ${"(".repeat(20_000)}"${S}"`];
  for (const source of refused) {
    const out = maskSource(source);
    assert.deepEqual(Object.keys(out).sort(), ["ok", "reason"]);
    assert.equal(out.ok, false);
    assert.deepEqual(shown(S, out.reason), [], out.reason);
    assert.equal(maskColumn("code", source), M);
  }
  assert.equal(maskSource(`var a = 1;${" ".repeat(300_000)}`).ok, false, "too long to parse in time");
  // The record's level decides: `let` and arrow functions are no ES5.
  assert.equal(maskSource("let f = () => 1;", { level: 5 }).ok, false);
  assert.equal(maskSource("let f = () => 1;", { level: 2021 }).ok, true);
  assert.equal(maskSource("let f = () => 1;").ok, true);
});

// --- the leaf ------------------------------------------------------------------------------------

test("B-240 AC3: src/mask/ is a leaf: it imports only its own files and the vendored parser; an import of the analyzer is found", () => {
  const outside = (file, text) => importsOf(file, text).filter((name) => !name.startsWith("src/mask/") && name !== "vendor/acorn/acorn.mjs");
  const modules = readdirSync(path.join(REPO_ROOT, "src", "mask"), { recursive: true })
    .map((name) => String(name).split(path.sep).join("/"))
    .filter((name) => name.endsWith(".ts"));
  assert.ok(modules.includes("text.ts") && modules.includes("code.ts"));
  for (const name of modules) assert.deepEqual(outside(`src/mask/${name}`, readFileSync(path.join(REPO_ROOT, "src", "mask", name), "utf8")), [], name);
  assert.deepEqual(outside("src/mask/text.ts", 'import { isSecretFieldName } from "../analyzer/api.js";'), ["src/analyzer/api.ts"]);
});

test("FIX-212: a secret assigned through a quoted property name in brackets is masked in error.source and in a log line, as one assigned through a dotted name is", () => {
  const value = ["blue", "horse7"].join("");
  const texts = [
    `x['password'] = '${value}'`,
    `x["password"] = "${value}";`,
    `cfg[ 'api_key' ]='${value}'`,
    `x[\`token\`] += '${value}'`,
    `a.b['password'] == '${value}'`,
    `Error at line 3: user['client_secret'] = '${value}' failed`,
    `{ ['password']: '${value}' }`,
  ];
  for (const text of texts) {
    const dotted = text.replace(/\[\s*["'`](\w+)["'`]\s*\]/, ".$1");
    assert.ok(!maskLogLine(dotted).value.includes(value), `a dotted name: ${dotted}`);
    assert.ok(!maskLogLine(text).value.includes(value), `a log line: ${text}`);
    const run = redactRun({ returned: false, logs: [text], error: { message: "boom", source: ["var ok = 1;", text, "return ok;"] } });
    assert.ok(!JSON.stringify(run).includes(value), `error.source: ${text}`);
    assert.equal(maskLogLine(maskLogLine(text).value).value, maskLogLine(text).value, `twice: ${text}`);
  }
  // Indexes that name no secret, and a secret's name in an index of something else, stay as they are.
  for (const text of [`x['name'] = '${value}'`, `list['password'].length`, `x['password']`, `a['token'] != null`, `b['note'] = 'hello world'`]) {
    assert.equal(maskLogLine(text).value, text, text);
  }
});

test("FIX-249: the last value residues of B-240 are masked in a result, a log line and a text, and the neighbours that name no secret stay", () => {
  const v = () => key(12);
  const shows = (text, value) => {
    for (const read of [(t) => maskResultString(t).value, (t) => maskLogLine(t).value]) assert.ok(!read(text).includes(value), text);
  };
  let value = v();
  shows(`https://a.example/x?q=1|https://b.example/y?api_key=${value}&z=1`, value);
  value = v();
  shows(`addHeader("Authorization", Token ${value})`, value);
  value = v();
  shows(`x.addHeader("Authorization", Digest username="u", response="${value}")`, value);
  value = v();
  shows(`Server=db;Password={${value.slice(0, 5)};${value.slice(5)}};User=x`, value.slice(5));
  value = v();
  shows(`var h = "Basic " + base64Encode("user:${value}");`, value);
  value = v();
  shows(`Credential=AKIA${hex(12).toUpperCase()}/20130524/us-east-1/s3/aws4_request,${value}`, value);
  for (const text of [
    (x) => `Cookie: a=b}${x}; sid=${x}2`,
    (x) => `Cookie: a=b]${x}; sid=${x}2`,
    (x) => `{"Cookie":"a=b\\${x}; other=${x}2"}`,
    (x) => `sysparm_query=nameLIKEx^"Cookie":"a=b", ${x}`,
    (x) => `Location: //user:${x}@host.example/path`,
    (x) => `r.setBasicAuth("svc" /* u, p */, "${x}")`,
    (x) => `r.setBasicAuth("svc" // u, p\n, "${x}")`,
  ]) {
    value = v();
    shows(text(value), value);
    shows(text(`${value}`).replace(value, `${value}`), value);
  }
  // Neighbours that name no secret.
  for (const text of [
    `https://a.example/x?q=1|https://b.example/y?page=2`,
    `addHeader("Accept", "json")`,
    `addHeader("X-Trace", abc)`,
    `Server=db;Port={1;2};User=x`,
    `var label = "Basic " + name;`,
    `var t = "Basic " + base64Encode(user + ":" + pw);`,
    `Credential=ab`,
    `// see docs at //example.com/path`,
    `r.setBasicAuth(user /* u, p */, pw)`,
  ]) {
    assert.equal(maskResultString(text).value, text, text);
  }
});

test("FIX-249: a secret over several lines of error.source is masked from the line that names or shows it to the literal's end", () => {
  const body = `${key(30)}${key(30)}`;
  const run = (source) => redactRun({ returned: false, logs: [], error: { message: "boom", source } }).error.source;
  const named = run(["var secret = `line one", `plain ${body} words`, `more ${body}`, "`;", "gs.info(1);"]);
  assert.deepEqual(named, [`var secret = \`${M}`, M, M, `${M}\`;`, "gs.info(1);"]);
  const pem = run(["var cfg = {", "  pem: `-----BEGIN PRIVATE KEY-----", `  ${body}`, `  ${body}`, "  -----END PRIVATE KEY-----`,", "  user: 1", "};"]);
  assert.ok(!pem.join("\n").includes(body));
  assert.equal(pem[5], "  user: 1");
  const plain = ["var note = `line one", "plain words", "`;"];
  assert.deepEqual(run(plain), plain);
});

test("FIX-283: a window that starts inside a PEM block masks the lines to its END, and a run of body lines at its start", () => {
  const body = `${key(30)}${key(30)}`;
  const run = (source) => redactRun({ returned: false, logs: [], error: { message: "boom", source } }).error.source;
  const cut = run(["var t = 1;", `  ${body}`, "abc=", "-----END PRIVATE KEY-----", "var u = 2;"]);
  assert.deepEqual(cut.slice(0, 3), [M, M, M]);
  assert.equal(cut[3], "-----END PRIVATE KEY-----");
  assert.equal(cut[4], "var u = 2;");
  const bare = run([`  ${body}`, `  ${body}`, "var u = 2;"]);
  assert.deepEqual(bare, [M, M, "var u = 2;"]);
  // A block that begins in the window is read as before; the lines before it stay, and a lone hash line stays.
  const whole = run(["var t = 1;", "-----BEGIN PRIVATE KEY-----", `  ${body}`, "-----END PRIVATE KEY-----", "var u = 2;"]);
  assert.equal(whole[0], "var t = 1;");
  assert.equal(whole[2], M);
  assert.equal(whole[4], "var u = 2;");
  const neighbours = [`  ${body}`, "var u = 2;", "const sha = a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2;"];
  assert.deepEqual(run(neighbours), neighbours);
});

test("FIX-283: a braced password with quotes or glued text, and a cookie list after a pair, are masked; their neighbours stay", () => {
  const readings = [maskResultString, maskLogLine];
  for (const read of readings) {
    if (read === maskLogLine)
      for (const text of ["password={a'b} tail", "password={a'b}cd tail", `Password={a"b;c}d;User=u`, "password={a;b}cd;x=1"]) {
        const out = read(text).value;
        assert.ok(!/[a-d]'?b|c}d|}cd/.test(out.replace(/User|tail|x=1/g, "")), `${text} -> ${out}`);
        assert.ok(out.includes(M), text);
      }
    for (const text of ["note={a'b} tail", "Server=db;Port={1;2};User=x", `{"a": 1} tail`]) assert.equal(read(text).value, text, text);
    assert.equal(read(`Server=h;Password={a;b}cd;U=1`).value, `Server=h;Password=${M};U=1`);
    // A stray quote makes a log line over-mask the rest (FIX-248); the value never shows.
    assert.ok(!/a'b|cd/.test(read(`Server=h;Password={a'b}cd;U=1`).value));
    assert.equal(read("Cookie: a=b, sid=V9x2k").value, `Cookie: ${M}, ${M}`);
    assert.equal(read(`{"Cookie": "a=b", sid=V9x2k}`).value, `{"Cookie": "${M}", ${M}}`);
    for (const text of ["Cookie: a=b, x=1", `"Cookie": "a=b", status=500`]) assert.ok(read(text).value.endsWith(text.slice(text.lastIndexOf(","))), text);
  }
  for (const text of ["password={a'b} tail", "Cookie: a=b, sid=V9x2k"]) {
    const once = maskLogLine(text).value;
    assert.equal(maskLogLine(once).value, once, text);
  }
  const win = redactRun({ returned: false, logs: [], error: { message: "boom", source: ['var c = "password={a\'b}cd";', "var n = 1;"] } }).error.source;
  assert.ok(!win[0].includes("a'b") && win[1] === "var n = 1;");
});

test("FIX-283: the corpus of braced and cookie-list forms shows none of its planted values", () => {
  for (let seed = 1; seed <= 60; seed++) {
    const { text, values } = bracedAndCookieForms(seed);
    const out = maskLogLine(text).value;
    assert.deepEqual(showing(out, values), [], `${seed}: ${text} -> ${out}`);
    assert.equal(maskLogLine(out).value, out, text);
  }
});

test("FIX-283: a braced password is masked whole in the free-text reading too, an object under a password's name as well, and masking twice changes nothing", () => {
  for (const [text, expected] of [
    ["password={abc}def and more", `password=${M} and more`],
    ["password={pa{ss}word} end", `password=${M} end`],
    ["password={pa}}ssWORD} end", `password=${M} end`],
    ["password={a;b}}SECRET} end", `password=${M} end`],
    [`password={"k":{"x":"SECRET1"}} tail`, `password=${M} tail`],
    [`password: {"a": 1, "b": 2} next`, `password: ${M} next`],
    ["password={abc} tail", `password=${M} tail`],
    [`password: {"hint": "x"} tail`, `password: ${M} tail`],
    [`{"a": 1} tail`, `{"a": 1} tail`],
    ["note={abc}def tail", "note={abc}def tail"],
  ]) {
    const once = maskText(text);
    assert.equal(once, expected, text);
    assert.equal(maskText(once), once, text);
  }
});

test("FIX-305: a braced password that never closes is masked to the end of its field in every reading; a closed one reads as version 22 reads it", () => {
  const V = ["Zq7", "kd9wp"].join("");
  const readings = { script: (t) => maskScript(t).value, text: (t) => maskText(t), log: (t) => maskLogLine(t).value, result: (t) => maskResultString(t).value };
  for (const text of [
    `password={abc}}${V}`,
    `password={abc}}${V};x=1 tail`,
    `password={abc}}${V} tail more`,
    `Server=h;Password={abc}}${V};U=1`,
    `{"cs": "Server=h;Password={abc}}${V};U=1", "n": 2}`,
  ]) {
    for (const [name, read] of Object.entries(readings)) {
      // A result string keeps `name=value` pairs; a connection string's member is masked in it.
      if (name === "result" && !/Server=/.test(text)) continue;
      const once = read(text);
      assert.ok(!once.includes(V) && once.includes(M), `${name}: ${text} -> ${once}`);
      assert.equal(read(once), once, `${name} twice: ${text}`);
    }
  }
  assert.equal(maskLogLine(`password={abc}}${V};x=1 tail`).value, `password=${M}`);
  assert.equal(maskText(`Server=h;Password={abc}}${V};U=1`), `Server=h;Password=${M}`);
  // A closed braced value and the text after it, and a brace that is no password's, read as version 22 reads them.
  for (const text of ["password={abc} tail", "password={abc}def;x=1 tail", "Server=h;Password={a;b}cd;U=1", "note={abc}}x tail", '{"a": 1} tail'])
    for (const [kind, read] of [
      ["script", readings.script],
      ["text", readings.text],
      ["log", readings.log],
    ])
      assert.equal(read(text), maskAsVersion22(text, kind), `${kind}: ${text}`);
});

test("FIX-305: the rule over-masks no ordinary line of the tracked text files by 2 % or more", () => {
  const lines = new Set();
  for (const dir of ["src/mask", "src/analyzer"])
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts")))
      for (const line of readFileSync(`${dir}/${file}`, "utf8").split("\n")) if (/[a-zA-Z]/.test(line)) lines.add(line.slice(0, 2000));
  let more = 0;
  for (const line of lines)
    for (const kind of ["script", "text", "log"]) {
      const now = kind === "script" ? maskScript(line).value : kind === "text" ? maskText(line) : maskLogLine(line).value;
      if (now !== maskAsVersion22(line, kind)) {
        more++;
        break;
      }
    }
  assert.ok(more / lines.size < 0.02, `${more} of ${lines.size} lines read differently`);
});

// --- FIX-241: what FIX-147's and FIX-148's catch-alls no longer mask ----------------------------------

/** Each place that prints a text: the journal's script (written, and read back by `history show`), a condition, a log line. */
const PRINTED = {
  "the journal's script": (text) => maskLine({ kind: "started", script: text }).script,
  "history show": (text) =>
    maskShown({ kind: "started", script: maskLine({ kind: "started", script: text }).script, scriptMasked: true, maskVersion: 25 }).script,
  "a condition": (text) => maskText(text),
  "a log line": (text) => maskLogLine(text).value,
};
const AGAIN = {
  "the journal's script": (text) => maskScript(text, true).value,
  "history show": (text) => maskScript(text, true).value,
  "a condition": (text) => maskText(text),
  "a log line": (text) => maskLogLine(text).value,
};
const KIND = { "the journal's script": "script", "history show": "script", "a condition": "text", "a log line": "log" };

test("FIX-241: prose that names a secret, a literal masked in part, a property's key and a commit id print as written in every place, a planted value beside each masked", () => {
  const V = key(12);
  const aws = `AKIA${chars("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", 16)}`;
  const commit = hex(40);
  const cases = [
    // 1. Prose that names a secret, with no value after the name, in a call's literal in a secret's value.
    [`var token =\n  gs.info('Enter your password') + '${V}'`, "'Enter your password'", Object.keys(PRINTED)],
    [`var password =\n  gs.warn("Wrong API key.") || "${V}"`, '"Wrong API key."', Object.keys(PRINTED)],
    // 2. A literal that a reading masked in part (the key's value by its shape) stays as that reading left it.
    [`var token =\n  gs.info('{"key":"${aws}"}') || '${V}'`, `'{"key":"${M}"}'`, Object.keys(PRINTED)],
    // 3. The key of gs.getProperty('…') with a property name's shape, B-240 AC1's sample included.
    [`var token = gs.getProperty('x_acme.api.token');`, "'x_acme.api.token'", Object.keys(PRINTED)],
    [`token = gs.getProperty('x.api_key') || '${V}'`, "'x.api_key'", Object.keys(PRINTED)],
    [`current.u_token == gs.getProperty('x.token', '${V}')`, "'x.token'", Object.keys(PRINTED)],
    // 4. A 40-hex commit id after the word `commit`.
    [`gs.info('deployed commit ${commit}');\npassword = '${V}';`, `'deployed commit ${commit}'`, Object.keys(PRINTED), ["a condition", "a log line"]],
    [`gs.info("Commit: ${commit}"); var x = 1;\nvar token = "${V}";`, `"Commit: ${commit}"`, Object.keys(PRINTED), ["a condition", "a log line"]],
  ];
  for (const [text, kept, places, before = places] of cases) {
    for (const place of places) {
      const masked = PRINTED[place](text);
      assert.ok(masked.includes(kept), `${place}: ${text} -> ${masked}`);
      assert.ok(!masked.includes(V) && !masked.includes(aws), `${place}: ${masked}`);
      assert.equal(AGAIN[place](masked), masked, `${place} twice: ${text}`);
      // Version 24 masked the shape whole there (or, for the commit id, its run, which FIX-148's shapes read in no script).
      if (before.includes(place)) assert.ok(!maskAsVersion24(text, KIND[place]).includes(kept), `${place} in version 24: ${text}`);
    }
  }
  // In the reading of FIX-147's catch-all, prose that ends in `:` stays too (a line that names a secret by `password:` still
  // has every literal masked by FIX-248's line rule, which the final text keeps).
  assert.equal(readingsOf(`token = gs.info('Enter your password:')`, "script").queries, `token = gs.info('Enter your password:')`);
  assert.equal(readingsOf(`token = gs.info('Enter your password:')`, "text").queries, `token = gs.info('Enter your password:')`);
});

test("FIX-241: a value after the name, prose with a digit, a literal masked in part that holds more, a key of another shape and a hex run after any other word stay masked", () => {
  const digits = chars("0123456789", 10);
  const V = key(12);
  const aws = `AKIA${chars("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", 16)}`;
  const commit = hex(40);
  const whole = [
    `var token =\n  gs.info('Enter your password ${digits}')`,
    `var token =\n  gs.info('Enter your password: ${V}')`,
    `var token =\n  gs.info('the password is qzvtrkbnwm')`,
    `var token =\n  gs.info('Enter 2 passwords')`,
    `var token =\n  gs.info('{"key":"${aws}"} the pin is ${digits}')`,
    `var token =\n  gs.info('{"key":"${aws}", "n":"qzvtrkbnwm"}')`,
    `token = gs.getProperty('u_x=${digits}')`,
    `token = gs.getProperty('${V}.${key(10)}')`,
    // One word that ends in a secret's name may be the value itself, and prose goes only to a message call.
    `var password = fn('Topsecret');`,
    `var token =\n  gs.info('Password')`,
    `var token =\n  gs.info('adminpassword')`,
    `request.setBasicAuth('admin', fn('Enter your password'));`,
    `var token =\n  fn('Enter your password')`,
    // A value's own `!` or `=` beside a marker is no operator before a name.
    `var token =\n  gs.info('{"key":"${aws}","note":"Welcome1!"}')`,
    `var token =\n  gs.info('${aws}:qzvtrkbnwm=')`,
    `var token =\n  gs.info('${aws}:Wqdxcceu95!')`,
  ];
  for (const text of whole)
    for (const place of ["the journal's script", "a condition", "a log line"]) {
      const masked = PRINTED[place](text);
      assert.notEqual(masked, text, `${place}: ${text}`);
      assert.ok(
        ![digits, V, aws, "qzvtrkbnwm", "Topsecret", "Password", "adminpassword", "Welcome1", "Wqdxcceu95", "Enter your password"].some((value) =>
          masked.includes(value),
        ),
        `${place}: ${masked}`,
      );
    }
  // A 40-hex run after any other word (or inside one, `recommit`) is still read by its shape in a condition and a log line.
  for (const lead of ["built at ", "recommit ", "sha ", "token commit ", "secret for commit "])
    for (const place of ["a condition", "a log line"])
      assert.equal(PRINTED[place](`gs.info('${lead}${commit}')`), `gs.info('${lead}${M}')`, `${place}: ${lead}`);
});

test("FIX-241's shapes over generated texts: each prints as written, no planted value shows, masking twice changes nothing", () => {
  let texts = 0;
  let wholeBefore = 0;
  for (const seed of [241, 242, 243, 244]) {
    for (let i = 0; i < 40; i++) {
      const { text, values, kept } = narrowedShapes(seed * 1000 + i);
      texts++;
      for (const place of ["the journal's script", "a condition", "a log line"]) {
        const masked = PRINTED[place](text);
        assert.deepEqual(showing(masked, values), [], `${place}: ${text} -> ${masked}`);
        for (const part of kept) assert.ok(masked.includes(part), `${place}: ${part} in ${masked}`);
        assert.equal(AGAIN[place](masked), masked, `${place} twice: ${text}`);
        if (kept.some((part) => !maskAsVersion24(text, KIND[place]).includes(part))) wholeBefore++;
      }
    }
  }
  assert.equal(texts, 160);
  // Version 24 masked the shape in 443 of the 480 readings: all but the journal's script for a commit id, which FIX-148's shapes never read there.
  assert.equal(wholeBefore, 443);
});
