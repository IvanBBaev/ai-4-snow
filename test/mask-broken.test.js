// FIX-118: text whose structure is broken is read the stricter way (src/mask/broken.ts). Offline.
// The glued-piece generator below is seeded: one seed always draws the same texts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { maskLine } from "../build/history.js";
import { MARKER, maskLogLine, maskScript, maskText } from "../build/mask/index.js";
import { assertLinear } from "./support/timing.mjs";

const M = MARKER;

function mulberry32(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NAMES = ["token", "u_token", "password", "apiKey", "current.u_token", "u_api_key", "client_secret", '"client_secret"', "u_password"];
const OPERATORS = ["=", "==", ":", ": ", " = ", " == ", "!=", "LIKE", " LIKE ", "IN", ">=", "===", "+="];
const QUOTES = ["'", '"', "`", ""];
/** What stands between two pieces, or before a value: an operator, a bracket, a stray quote, a comment, a call's start. */
const PIECES = '^ ) ( , ; \' " ` if ( && || + // /* */ { } [ ] var x= gs.info( gr.addQuery( \'active=true^ ^OR current.getValue("u_secret") x return  \\ = < /'
  .split(" ")
  .map((piece) => piece.replaceAll(" ", " "))
  .concat([" ", "\n"]);
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";

const LOWER = "abcdefghijklmnopqrstuvwxyz";
const DIGITS = "123456789";

/**
 * Texts of names, operators and planted values glued with no separator or with a stray piece between them.
 * The values are key-like, and with `kinds` also digits, hex, a word with a number, and letters with signs.
 */
function gluedTexts(seed, n, kinds) {
  const random = mulberry32(seed);
  const one = (list) => list[Math.floor(random() * list.length)];
  const some = (alphabet, length) => Array.from({ length }, () => one(alphabet)).join("");
  const key = () => `Zq${some(ALPHABET, 8)}7`;
  const makers = [
    key,
    () => some(DIGITS, 8),
    () => some("0123456789abcdef", 32),
    () => `Zu${some(LOWER, 5)}${some(DIGITS, 4)}!`,
    () => `z${some(LOWER, 2)}%$${some(ALPHABET, 5)}`,
  ];
  return Array.from({ length: n }, () => {
    const values = [];
    const parts = [];
    for (let left = 1 + Math.floor(random() * 4); left > 0; left--) {
      const value = (kinds ? one(makers) : key)();
      values.push(value);
      for (let glue = Math.floor(random() * 3); glue > 0; glue--) parts.push(one(PIECES));
      const quote = one(QUOTES);
      const lead = random() < 0.15 ? one(PIECES) : "";
      parts.push(random() < 0.2 ? `${quote}${value}${quote}${one(OPERATORS)}${one(NAMES)}` : `${one(NAMES)}${one(OPERATORS)}${lead}${quote}${value}${quote}`);
    }
    return { text: parts.join(""), values };
  });
}

/** The fuzz's texts: key-like values under two seeds, then values of every kind. */
const TEXTS = [...gluedTexts(1, 1500, false), ...gluedTexts(118, 1500, false), ...gluedTexts(2118, 2500, true)];

const READINGS = {
  // A masked line masked again says so (`scriptMasked`).
  "the journal's script": (text, scriptMasked) => maskLine({ kind: "started", script: text, ...(scriptMasked ? { scriptMasked } : {}) }).script,
  "a condition": (text) => maskText(text),
  "an encoded query": (text) => maskText(text, "query"),
  "a log line": (text) => maskLogLine(text).value,
};

/**
 * The planted values (by their number, over all TEXTS) that still show, each one a value the
 * masking before FIX-002 (B-250) showed too when it read the same text: the script as a log line, the
 * others as themselves. They have no name next to them, or their text names no secret. A number that is
 * not here is a value the release before masked.
 */
const SHOWN_BEFORE = {
  "the journal's script": [
    761, 841, 1078, 1249, 1414, 2281, 2325, 3315, 3332, 3347, 3624, 5133, 6266, 6892, 7333, 7467, 7630, 7651, 7936, 8340, 8441, 8741, 8977, 8985, 9035, 10154,
    10423, 10475, 10649, 10881, 10894, 11132, 11806, 12019, 12180, 12463, 12593, 13044, 13123, 13376, 13377, 13645,
  ],
  "a condition": [
    26, 761, 841, 1078, 1249, 1414, 2006, 2281, 2325, 3315, 3332, 3347, 3624, 4296, 4824, 4916, 5133, 5313, 5328, 6266, 6892, 7145, 7180, 7333, 7467, 7480,
    7499, 7502, 7531, 7538, 7543, 7553, 7573, 7578, 7608, 7626, 7630, 7643, 7651, 7655, 7669, 7670, 7687, 7725, 7731, 7743, 7744, 7804, 7806, 7835, 7872, 7925,
    7936, 8045, 8056, 8067, 8111, 8113, 8114, 8133, 8153, 8228, 8257, 8276, 8292, 8336, 8340, 8388, 8393, 8398, 8415, 8441, 8452, 8465, 8535, 8569, 8574, 8589,
    8684, 8690, 8718, 8741, 8757, 8795, 8820, 8821, 8851, 8857, 8866, 8895, 8902, 8906, 8909, 8936, 8977, 8985, 8991, 9035, 9083, 9099, 9173, 9177, 9179, 9257,
    9275, 9303, 9358, 9364, 9368, 9377, 9455, 9476, 9477, 9519, 9535, 9594, 9626, 9663, 9684, 9696, 9698, 9699, 9712, 9728, 9749, 9760, 9767, 9823, 9836, 9841,
    9865, 9874, 9884, 9909, 9911, 9976, 9981, 10009, 10027, 10051, 10053, 10064, 10147, 10154, 10161, 10191, 10197, 10203, 10215, 10298, 10321, 10395, 10423,
    10445, 10452, 10475, 10494, 10501, 10530, 10557, 10649, 10658, 10675, 10688, 10758, 10765, 10768, 10798, 10806, 10849, 10880, 10881, 10894, 10919, 10961,
    10977, 11002, 11015, 11048, 11107, 11109, 11130, 11132, 11145, 11234, 11250, 11254, 11263, 11264, 11313, 11316, 11347, 11383, 11410, 11506, 11545, 11573,
    11581, 11585, 11596, 11657, 11686, 11721, 11746, 11764, 11802, 11803, 11806, 11818, 11835, 11886, 11965, 12006, 12019, 12026, 12036, 12049, 12073, 12157,
    12180, 12204, 12231, 12244, 12260, 12264, 12303, 12317, 12318, 12357, 12370, 12380, 12412, 12417, 12426, 12461, 12463, 12474, 12501, 12524, 12593, 12623,
    12651, 12662, 12667, 12674, 12755, 12855, 12856, 12896, 12918, 12936, 12952, 12982, 13004, 13044, 13046, 13051, 13054, 13057, 13071, 13123, 13156, 13169,
    13190, 13238, 13316, 13376, 13377, 13459, 13480, 13492, 13496, 13529, 13538, 13555, 13556, 13570, 13602, 13632, 13645, 13652,
  ],
  "an encoded query": [
    26, 761, 841, 1078, 1245, 1249, 1414, 2281, 2325, 2669, 3315, 3332, 3347, 3494, 3624, 4296, 4916, 4966, 5133, 6266, 6892, 7083, 7333, 7430, 7467, 7499,
    7531, 7543, 7553, 7578, 7608, 7630, 7651, 7655, 7669, 7670, 7725, 7731, 7744, 7761, 7803, 7806, 7872, 7936, 8045, 8111, 8133, 8228, 8336, 8340, 8388, 8441,
    8452, 8535, 8569, 8574, 8589, 8690, 8718, 8741, 8821, 8895, 8906, 8909, 8936, 8949, 8977, 8985, 9059, 9099, 9122, 9177, 9179, 9194, 9257, 9303, 9358, 9364,
    9377, 9455, 9477, 9663, 9698, 9699, 9712, 9760, 9767, 9823, 9841, 9865, 9884, 9909, 9911, 9945, 9981, 10009, 10051, 10064, 10154, 10191, 10211, 10215,
    10288, 10298, 10321, 10395, 10452, 10475, 10557, 10758, 10881, 10894, 10977, 11015, 11107, 11109, 11145, 11250, 11347, 11350, 11490, 11506, 11545, 11573,
    11581, 11585, 11596, 11721, 11726, 11764, 11802, 11806, 11818, 11835, 11917, 11965, 12006, 12019, 12026, 12089, 12157, 12180, 12231, 12234, 12244, 12260,
    12264, 12417, 12463, 12501, 12593, 12623, 12667, 12855, 12856, 12918, 12936, 12980, 13051, 13054, 13071, 13156, 13169, 13184, 13316, 13376, 13377, 13450,
    13459, 13529, 13607, 13632, 13645, 13652,
  ],
  "a log line": [
    26, 761, 841, 1078, 1249, 1414, 2281, 2325, 3315, 3332, 3347, 3624, 4296, 4916, 5133, 5313, 6266, 6892, 7333, 7467, 7480, 7499, 7531, 7538, 7543, 7553,
    7573, 7578, 7608, 7626, 7630, 7643, 7651, 7655, 7669, 7670, 7687, 7725, 7731, 7743, 7744, 7804, 7806, 7835, 7872, 7925, 7936, 8045, 8056, 8067, 8111, 8113,
    8114, 8133, 8153, 8228, 8257, 8292, 8336, 8340, 8388, 8393, 8415, 8441, 8452, 8465, 8535, 8569, 8574, 8589, 8684, 8690, 8718, 8741, 8757, 8795, 8820, 8821,
    8851, 8857, 8866, 8895, 8902, 8906, 8909, 8936, 8977, 8985, 8991, 9035, 9083, 9099, 9177, 9179, 9257, 9275, 9303, 9358, 9364, 9368, 9377, 9455, 9476, 9477,
    9519, 9535, 9594, 9626, 9663, 9684, 9696, 9698, 9699, 9712, 9728, 9749, 9760, 9767, 9823, 9836, 9841, 9865, 9874, 9884, 9909, 9911, 9976, 9981, 10009,
    10027, 10051, 10053, 10064, 10147, 10154, 10161, 10191, 10197, 10203, 10215, 10298, 10321, 10395, 10423, 10445, 10452, 10475, 10494, 10501, 10530, 10557,
    10649, 10658, 10675, 10688, 10758, 10765, 10768, 10798, 10806, 10849, 10880, 10881, 10894, 10919, 10961, 10977, 11002, 11015, 11019, 11073, 11107, 11109,
    11130, 11132, 11145, 11234, 11250, 11254, 11263, 11264, 11292, 11313, 11316, 11347, 11383, 11410, 11475, 11506, 11545, 11573, 11581, 11585, 11596, 11657,
    11721, 11746, 11764, 11802, 11803, 11806, 11818, 11835, 11886, 11965, 12006, 12019, 12026, 12036, 12049, 12073, 12157, 12180, 12204, 12231, 12244, 12260,
    12264, 12303, 12317, 12318, 12357, 12370, 12380, 12412, 12417, 12426, 12461, 12463, 12474, 12501, 12524, 12593, 12623, 12651, 12662, 12667, 12674, 12755,
    12855, 12856, 12896, 12918, 12936, 12952, 12982, 13004, 13044, 13046, 13051, 13054, 13057, 13071, 13123, 13134, 13145, 13156, 13161, 13169, 13190, 13238,
    13316, 13376, 13377, 13437, 13459, 13480, 13496, 13529, 13538, 13556, 13570, 13602, 13632, 13645,
  ],
};

for (const [reading, mask] of Object.entries(READINGS)) {
  test(`property (FIX-118): in glued pieces read as ${reading}, no value shows that the masking before FIX-002 hid, and masking twice changes nothing`, () => {
    const before = new Set(SHOWN_BEFORE[reading]);
    const leaks = [];
    let number = 0;
    for (const { text, values } of TEXTS) {
      const masked = mask(text);
      for (const value of values) {
        if (masked.includes(value) && !before.has(number)) leaks.push(`${number}: ${text} => ${masked}`);
        number++;
      }
      assert.equal(mask(masked, true), masked, `masking again: ${text}`);
    }
    assert.ok(number > 12000, `${number} values planted`);
    assert.deepEqual(leaks, []);
  });
}

// The value's halves apart, so that no committed line looks like a credential.
const value = ["Zq7uX0V", "mWe8jT4"].join("");

test("FIX-002's examples of broken text show no value in any reading (FIX-118)", () => {
  const examples = [
    `token: ^'${value}'`,
    `token: ^${value}`,
    `current.u_password = )"${value}"`,
    `// 'a token' '${value}'\nvar x = 1;`,
    `x = 1; /* "u_secret" "${value}" */`,
    `"client_secret="apiKey=if (current.getValue("u_secret") == "${value}")`,
    `\${protocol}://host/token/abcu_token=*/${value}`,
    `u_token=a,u_tokenLIKEtoken: ${value}`,
    `var password = 'it's ${value}';`,
  ];
  for (const [reading, mask] of Object.entries(READINGS)) {
    for (const text of examples) assert.ok(!mask(text).includes(value), `${reading}: ${text} => ${mask(text)}`);
  }
});

/** Values that look like nothing special: a word and a number, digits, a sys_id's form, words. */
const PLAIN = ["Summer2026", "50098597", "a8f98bb0eb32010045e1a5115206fe3a", "correct-horse", "correcthorse"];

test("a value whose name an earlier masked value took along is masked whatever its shape (FIX-118)", () => {
  for (const plain of PLAIN) {
    const texts = [
      `active=true^u_token=abc^ORu_password=abc^stateIN1,2,3password: ${plain}`,
      `token=pass=,3pwd: ${plain}`,
      `query u_token=ab,1current.u_api_key=="${plain}"&& x y`,
    ];
    for (const text of texts) {
      for (const [reading, mask] of Object.entries(READINGS)) assert.ok(!mask(text).includes(plain), `${reading}: ${text} => ${mask(text)}`);
    }
  }
});

/** Each name that `secretName` in src/mask/masking.json holds, in its spellings. */
const SECRET_NAMES = [
  ...["password", "passwd", "passphrase", "pass", "pwd", "secret", "token", "credential", "credentials"],
  ...["api", "private", "access", "secret", "client", "signing", "encryption", "account"].flatMap((of) =>
    ["_key", "-key", ".key", "key", "Key"].map((key) => of + key),
  ),
].flatMap((name) => [name, name.toUpperCase(), name.charAt(0).toUpperCase() + name.slice(1)]);

test("every name of a secret is found where an earlier masked value took it along (FIX-118)", () => {
  for (const name of SECRET_NAMES) {
    const text = `active=true^u_token=abc^ORu_password=abc^stateIN1,2,3${name}: Summer2026`;
    for (const [reading, mask] of Object.entries(READINGS)) assert.ok(!mask(text).includes("Summer2026"), `${reading}: ${text} => ${mask(text)}`);
  }
});

test("a term whose value holds a secret's name, a closing bracket and an operator is no whole encoded query (FIX-118)", () => {
  for (const [text, planted] of [
    ["u_token=a^u_password=b,3password): Summer2026!", "Summer2026"],
    ["u_secret>=(password): 47895350", "47895350"],
    ["u_token=a^u_password=b,3password']: Summer2026!", "Summer2026"],
  ]) {
    for (const [reading, mask] of Object.entries(READINGS)) assert.ok(!mask(text).includes(planted), `${reading}: ${text} => ${mask(text)}`);
  }
});

test("a broken script is cut to its outline whatever secret it names, also one that holds the marker's text; a line already masked is not (FIX-118)", () => {
  const names = [
    "u_token",
    "passValue",
    "u_passHash",
    "pass_clear",
    "userPass",
    "smtpPassHash",
    "u_secret_key",
    "apiKey",
    "access-key",
    "accountKey",
    "credentials",
    "pwd2",
  ];
  for (const name of names) {
    for (const plain of PLAIN) {
      const { value: masked } = maskScript(`${name} = ^${plain}`);
      assert.ok(!masked.includes(plain), `${name}: ${masked}`);
    }
  }
  // A masked script copied from the journal, edited and left broken.
  const { script } = maskLine({ kind: "started", script: `var a = "${M}"; gr.addQuery('u_token', ^'correct-horse'); gr.query(;` });
  assert.ok(!script.includes("horse"), script);
  assert.equal(maskLine({ kind: "started", script, scriptMasked: true }).script, script);
  assert.ok(!maskScript("r.setBasicAuth('svc', 'correcthorse'").value.includes("horse"));
});

test("pieces glued in text that parses are read as broken: a string, a call or an element before a template, an encoded query's term as one name (FIX-118)", () => {
  const texts = [
    `"client_secret"===current.getValue("u_secret")\`${value}\``,
    `u_token == 'a'\`${value}\``,
    `u_token == a[1]\`${value}\``,
    `u_password == x ^ORapiKeyIN${value}`,
    "u_password == x ^ORapiKeyINabcdefgh",
  ];
  for (const text of texts) {
    for (const [reading, mask] of Object.entries(READINGS)) assert.doesNotMatch(mask(text), /Zq7|abcdefgh/, `${reading}: ${text}`);
  }
});

test("names that hold a digit, an abbreviation or a secret's word after another one stay in text that parses and in prose (FIX-118)", () => {
  const names = [
    "getOAuth2Token",
    "base64Password",
    "isSHA256Token",
    "login2faToken",
    "user123password",
    "getUser2Password",
    "getUserpassword",
    "isValidtoken",
    "getX509CertPEMToken",
    "grSysUsrTknCrd",
  ];
  const same = ["gs.info(sha256Password);", "new x_acme.OAuth2Token().isValid(current)", ...names.map((name) => `gs.info(${name}(x));`)];
  for (const text of same) {
    for (const [reading, mask] of Object.entries(READINGS)) assert.equal(mask(text), text, reading);
  }
  const line = "getOAuth2Token() failed for INC0010042 user abel.tuter2 sys_id a8f98bb0eb32010045e1a5115206fe3a";
  assert.equal(maskLogLine(line).value, line);
});

test("the journal keeps the outline of a script that does not parse and names a secret, and nothing else of it (FIX-118)", () => {
  const line = maskLine({ kind: "started", script: `var gr = new GlideRecord('u_vault');\ngr.addQuery('u_token', '${value}' 'plainword');\ngr.query(;` });
  assert.equal(line.script, `var gr = new GlideRecord('${M}');\ngr.addQuery('u_token', '${M}' '${M}');\ngr.query(;`);
  assert.equal(line.scriptMasked, true);
  // With no secret named, broken text is kept as it was: there is nothing to look for.
  const plain = "var gr = new GlideRecord('incident');\ngr.query(;";
  assert.equal(maskLine({ kind: "started", script: plain }).script, plain);
});

test("text that parses keeps its structure: only a bare value, and a comment or a regular expression that names a secret, are read by shape (FIX-118)", () => {
  const same = [
    "// FIX-067: the token of INC0010042 is read below\ngs.info('password reset for ' + current.number);",
    "if (/[Pp]assword|u_x2/.test(line)) gs.info('sys_id a8f98bb0eb32010045e1a5115206fe3a');",
    "var h = 0; h ^= s.charCodeAt(i); gs.info('token hash ' + h);",
  ];
  for (const script of same) assert.equal(maskScript(script).value, script);
  // A value that is code after a secret's name: the script is read as a log line too, which masks it (FIX-NEW).
  assert.equal(
    maskScript('var r = new sn_ws.RESTMessageV2(); r.setRequestHeader("Accept", "application/json"); var token = getToken();').value,
    `var r = new sn_ws.RESTMessageV2(); r.setRequestHeader("Accept", "application/json"); var token = ${M};`,
  );
  assert.equal(maskScript("var token = sha256ToBase64(input); var u_api_key2 = getKey(1);").value, `var token = ${M}; var u_api_key2 = ${M};`);
  assert.equal(maskScript(`if (state != x ^ ${value} == password) y();`).value, `if (state != x ^ ${M} == ${M}) y();`);
  assert.equal(maskScript(`x(); // token then ${value}`).value, `x(); // token then ${M}`);
  // Masking can leave code that does not parse: the rest of the script still stays, also when it is masked again.
  const broken = maskScript("var o = { password: user.getValue('x'), name: 'Abel Tuter' };").value;
  assert.ok(broken.endsWith(", name: 'Abel Tuter' };"), broken);
  assert.equal(maskScript(broken, true).value, broken);
  // An unquoted value masked on a first pass leaves a marker where code stood: the script is still read as one that parses.
  const numeric = "var password = 12345678; gs.info('incident list');";
  assert.equal(maskScript(numeric).value, `var password = ${M}; gs.info('incident list');`);
  assert.equal(maskScript(maskScript(numeric).value).value, maskScript(numeric).value);
});

test("a log line or a condition that names a secret and is no code keeps its words, names and ids (FIX-118)", () => {
  const same = [
    "Rotated the token of user abel.tuter (a8f98bb0eb32010045e1a5115206fe3a) at 2026-12-15 10:20:30",
    "Can't read the password, it's empty for INC0010042",
    "password reset requested via RESTMessageV2 v3, sha256ToBase64 ok",
    "a.sys_id = b.ref AND a.u_token_type = 'bearer'",
  ];
  for (const text of same.slice(0, 3)) assert.equal(maskLogLine(text).value, text);
  assert.equal(maskText("sys_idIN960fe5879ca08f938d6eec33caf6c165^u_token_typeINa,b", "query"), "sys_idIN960fe5879ca08f938d6eec33caf6c165^u_token_typeINa,b");
  assert.equal(maskText(same[3]), same[3]);
});

test("an encoded query, a condition in SQL's form and a JSON line are no broken text: a secret's word compared or a field with a digit changes nothing (FIX-118)", () => {
  const query = READINGS["an encoded query"];
  const condition = READINGS["a condition"];
  const log = READINGS["a log line"];
  for (const text of [
    "u_string_1=token^active=true",
    "u_choice_2=secret^ORu_choice_2=other^number=INC0010042",
    "category2LIKEpassword^number=INC0010042",
    "u_string_1!=token^u_string_1=abc",
    "u_token_type=x^sys_idINa8f98bb0eb32010045e1a5115206fe3a^ORDERBYu_x3_y2",
    "cmdb_ciDYNAMICa8f98bb0eb32010045e1a5115206fe3a^short_descriptionLIKEtoken",
  ])
    assert.equal(query(text), text);
  for (const text of ["u_string_1 = 'password' AND active = 1", "u_2fa_mode != 'oauth2' OR caller_id.u_code2 LIKE 'secret'"])
    assert.equal(condition(text), text);
  for (const text of [
    '{"u_string_1":"password","n":1}',
    '{"field_2": "password", "INC0010042": "token expired"}',
    "pass: 120 of 130, token ok",
    "compass: north2 token ok",
    "bypass: rule12 applied, token ok",
    "token of INC0010042: abel.tuter2 == 'password' ok",
  ])
    assert.equal(log(text), text);
  // The same at random: fields that name no secret, compared with secrets' words, ids and names.
  const random = mulberry32(4118);
  const one = (list) => list[Math.floor(random() * list.length)];
  const fields = ["u_string_1", "category2", "caller_id.u_code2", "number", "u_x3_y2", "sys_id", "u_token_type", "u_2fa_mode", "u_oauth2_client"];
  const words = [
    "token",
    "password",
    "secret",
    "INC0010042",
    "a8f98bb0eb32010045e1a5115206fe3a",
    "api_key",
    "RESTMessageV2",
    "abel.tuter2",
    "v1.2.3",
    "Patch 3",
  ];
  for (let n = 0; n < 1500; n++) {
    const terms = (operators, quote, joins) =>
      Array.from({ length: 1 + Math.floor(random() * 4) }, (_, i) => `${i ? one(joins) : ""}${one(fields)}${one(operators)}${quote}${one(words)}${quote}`).join(
        "",
      );
    const encoded = terms(["=", "!=", "LIKE", "STARTSWITH", "IN", "NOT IN", ">="], "", ["^", "^OR", "^NQ"]);
    assert.equal(query(encoded), encoded);
    const sql = terms([" = ", " != ", " LIKE "], "'", [" AND ", " OR "]);
    assert.equal(condition(sql), sql);
    const json = JSON.stringify({ [one(fields)]: one(words), [one(words.slice(3, 5))]: one(words), n });
    assert.equal(log(json), json);
  }
  // Glued text in a string of a JSON line is broken all the same.
  assert.ok(!log(JSON.stringify({ message: `x token: 'a'b ^${value}` })).includes(value));
});

test("in glued text a word of ordinary pieces stays, and a marker names no secret (FIX-118)", () => {
  assert.equal(maskLogLine(`password='a'b myScriptString`).value.endsWith(" myScriptString"), true);
  const line = `${M} found for INC0010042's owner (x)y`;
  assert.equal(maskLogLine(line).value, line);
});

test("a value glued to a call or to the next name is masked: hex, digits, a key in lower case (FIX-118)", () => {
  const hex = ["c67e805cc31bbc8f", "055120dfb2c9728b"].join("");
  for (const [text, planted] of [
    [`u_token!=${hex}gs.info("x")`, hex],
    ['u_token!=zq7x9ab3kk21pdgs.info("x")', "zq7x9ab3kk21"],
    [`u_token==x^${hex}==password`, hex],
    // A name in quotes masked as a value, and the literal compared with it.
    [`token=35578191||"client_secret" == '${hex}'`, hex],
    ['client_secretLIKE`Zq4`+"client_secret"=="plainword"', "plainword"],
    ['="client_secret"!=\n69713829u_password===x(', "69713829"],
  ]) {
    for (const [reading, mask] of Object.entries(READINGS)) assert.ok(!mask(text).includes(planted), `${reading}: ${text} => ${mask(text)}`);
  }
});

test("the stricter reading is linear in the text's length (FIX-118)", () => {
  const fill = (unit) => (size) => unit.repeat(Math.ceil(size / unit.length));
  const texts = {
    "names glued into one word": fill("tokenpassword"),
    "a long word": (size) => `${fill("a1Bc")(size)}password`,
    "open brackets": (size) => `${fill("(")(size)} password='x'`,
    "stray quotes": fill(`password=${value}'"`),
    "comments that name a secret": fill(`/* token=${value} */ x=1;\n`),
    // The parser looks each `let` up among those before it: a line this long, or a script over 256 KB, is not parsed.
    "one let after another": (size) => `var token=t;${Array.from({ length: size / 11 }, (_, i) => `let a${i}=1;`).join("")}`,
    // Letters of an operator in every word: each could end a value before a name.
    "operators in one word": (size) => `token ${fill("INa")(size)}`,
    "operators in a JSON string": (size) => `{"token_type":"x","data":"${fill("MAINaINbLIKEIN")(size)}`,
    "a name after each operator": fill("a1=token"),
    "underscores after a value": (size) => `token=x ${fill("_")(size)}`,
  };
  for (const [name, text] of Object.entries(texts)) {
    // Both sizes are over MAX_PARSED.line (src/mask/broken.ts), and but for the `let`s under MAX_PARSED.script, so that
    // each reading takes the same way at both.
    const sizes = [20_000, name === "one let after another" ? 990_000 : 240_000];
    for (const [reading, mask] of Object.entries(READINGS)) {
      // The masking keeps the last text it parsed, so another one comes between two runs of the same.
      const run = (input) => [mask("x"), mask(input)];
      assertLinear(run, text, sizes, 6, `${name} as ${reading}`);
    }
  }
});

/**
 * FIX-002's generator of glued pieces (gluedfrag) and the family of pieces glued with `^` and `)` (FIX-118's draft), as
 * FIX-002 measured them: per seed and family, the same texts, each with its planted values. `targeted`: the value stands
 * where a rule finds it; a bare literal between statements stands where none does.
 */
function gluedPieces(seed, family) {
  let a = seed >>> 0;
  const rnd = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n) => Math.floor(rnd() * n);
  const pick = (xs) => xs[int(xs.length)];
  const AL = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const tail = (n) => Array.from({ length: n }, () => AL[int(AL.length)]).join("");
  let serial = seed * 1000003;
  let values = [];
  const mk = (prefix, planted) => () => {
    const v = `${prefix}${(serial++).toString(36)}x${tail(4)}`;
    if (planted) values.push(v);
    return v;
  };
  const V = mk("Zq7", true);
  const U = mk("Uq7", false);
  const Q = () => pick(["'", '"']);
  const SNAME = ["password", "token", "api_key", "apiKey", "client_secret", "access_token", "secret", "pwd", "passphrase", "private_key"];
  const UNAME = ["u_password", "u_token", "u_api_key", "u_client_secret", "u_secret"];
  const HOST = () => pick(["api.example.com", "svc.example.org", "example.net"]);
  const secretStmt = (q = Q()) =>
    pick([
      () => `var ${pick(SNAME)} = ${q}${V()}${q};`,
      () => `current.${pick(UNAME)} = ${q}${V()}${q};`,
      () => `if (current.${pick(UNAME)} == ${q}${V()}${q}) x = 1;`,
      () => `if (${q}${V()}${q} == current.${pick(UNAME)}) x = 1;`,
      () => `if (current.getValue(${q}${pick(UNAME)}${q}) == ${q}${V()}${q}) x = 1;`,
      () => `if (gs.getProperty(${q}x.api_key${q}) == ${q}${V()}${q}) x = 1;`,
      () => `r.setBasicAuth(${q}admin${q}, ${q}${V()}${q});`,
      () => `r.setRequestHeader(${q}Authorization${q}, ${q}Bearer ${V()}${tail(24)}${q});`,
      () => `r.setEndpoint(${q}https://${HOST()}/v1/items?api_key=${V()}${q});`,
      () => `r.setEndpoint(${q}https://${HOST()}/token/${V()}/items${q});`,
      () => `gr.addEncodedQuery(${q}${pick(UNAME)}=${V()}^active=true${q});`,
      () => `gr.${pick(UNAME)} = ${q}${V()}${q};`,
    ])();
  const filler = (q = Q()) =>
    pick([
      () => `var count = ${int(100)};`,
      () => `gs.info(${q}done${q});`,
      () => `gr.query();`,
      () => `if (gr.next()) { y = 2; }`,
      () => `var name = ${q}${U()}${q};`,
      () => `x = q(${q}${U()}${q});`,
    ])();
  const head = (q = Q()) =>
    pick([
      `${q}https://${HOST()}/v1/items?api_key=${q}`,
      `${q}https://${HOST()}/v1/items?token=${q}`,
      `${q}API token: ${q}`,
      `${q}password: ${q}`,
      `${q}client_secret=${q}`,
      `${q}${pick(UNAME)}=${q}`,
    ]);
  const lit = (q = Q()) => `${q}${V()}${q}`;
  const families = {
    gluedfrag: () => {
      const parts = [];
      for (let i = 0, k = 2 + int(3); i < k; i++)
        parts.push(pick([() => secretStmt(), () => filler(), () => head(), () => `${pick(SNAME)}=`, () => lit(), () => `${pick(UNAME)}=${V()}`])());
      return parts.join("");
    },
    glued14: () => {
      const parts = [];
      for (let i = 0, k = 2 + int(4); i < k; i++)
        parts.push(
          pick([
            () => secretStmt(),
            () => filler(),
            () => head(),
            () => `${pick(SNAME)}${pick(["=", ": ", ":", " = ", "=="])}`,
            () => lit(),
            () => `${pick(UNAME)}=${V()}`,
            () => `${pick(SNAME)}: ^${V()}`,
            () => `${pick(SNAME)}=${V()})`,
            () => pick(["^", ")", "(", ";", ",", "+"]),
            () => `${pick(SNAME)}${pick([" == ", "="])}${lit()}`,
          ])(),
        );
      return parts.join("");
    },
  };
  return () => {
    values = [];
    const text = families[family]();
    return { text, values };
  };
}

/**
 * Where a value that shows stands: 1, in a string argument of a call that is a secret-named name's value
 * (`u_api_key=<value>gr.addEncodedQuery("u_secret=<value>^…")`); 2, glued onto the next statement's receiver
 * (`u_token=<value>gr.query()`); else where no rule targets it, a bare literal between statements.
 */
const SECRET_LABEL = "(?:password|passwd|pwd|passphrase|secret|token|api_?key|apiKey|private_key|client_secret|access_token)";
const IN_ARGUMENT = new RegExp(`${SECRET_LABEL}\\s*(?:===?|!==?|:=|=|:)\\s*(?:<o>)?[\\w$.]*\\(\\s*(['"])[^'"]*<V>`, "i");
const GLUED_RECEIVER = /(?:=|:)\s*<V>[A-Za-z_$]/;
const placeOf = (shape) => (IN_ARGUMENT.test(shape) ? "argument" : GLUED_RECEIVER.test(shape) ? "receiver" : "untargeted");

test("in glued text that parses, a value in a call's argument or glued onto the next receiver shows in no reading: FIX-002's glued pieces and seeds (FIX-NEW)", () => {
  const readings = {
    "the journal's script": (text) => maskLine({ kind: "started", script: text }).script,
    "a condition": (text) => maskText(text),
    "a log line": (text) => maskLogLine(text).value,
  };
  const shown = Object.fromEntries(Object.keys(readings).map((reading) => [reading, { argument: 0, receiver: 0, untargeted: 0 }]));
  for (const seed of [11, 12, 13])
    for (const family of ["gluedfrag", "glued14"]) {
      const next = gluedPieces(seed, family);
      for (let n = 0; n < 500; n++) {
        const { text, values } = next();
        for (const [reading, mask] of Object.entries(readings)) {
          const masked = mask(text);
          for (const value of values) {
            if (!masked.includes(value)) continue;
            const shape = values.reduce((part, other) => part.split(other).join(other === value ? "<V>" : "<o>"), text);
            shown[reading][placeOf(shape)]++;
          }
        }
      }
    }
  // The untargeted values are the known residue: a bare literal between statements, which no rule finds (a change of this
  // count is a change of the masking, to be looked at and pinned again).
  assert.deepEqual(shown, {
    "the journal's script": { argument: 0, receiver: 0, untargeted: 185 },
    "a condition": { argument: 0, receiver: 0, untargeted: 186 },
    "a log line": { argument: 0, receiver: 0, untargeted: 186 },
  });
});

test("a value glued to code or in a call's argument shows neither in the journal's script, written or masked again on read, nor in a condition (FIX-NEW)", () => {
  let made = 0;
  const value = () => `Zq7g${(made++).toString(36)}x${"kQ7w".slice(made % 4)}Hn`;
  const inputs = [
    () => {
      const [glued, term] = [value(), value()];
      return [`u_api_key=${glued}gr.addEncodedQuery("u_secret=${term}^active=true");`, [glued, term]];
    },
    () => {
      const term = value();
      return [`var token = gr.addEncodedQuery('active=true^u_password=${term}');`, [term]];
    },
    () => {
      const term = value();
      return [`access_token: gr.addEncodedQuery('u_api_key=${term}^active=true');`, [term]];
    },
    () => {
      const glued = value();
      return [`u_token=${glued}gr.query();`, [glued]];
    },
    () => {
      const glued = value();
      return [`if (gr.next()) { y = 2; }password=${glued}gs.info("done");`, [glued]];
    },
  ];
  const shown = [];
  for (const make of inputs) {
    const [script, values] = make();
    const written = maskLine({ kind: "started", script });
    const fields = [
      ["written to the journal", written.script],
      // A line that an older masking wrote is masked again when it is read (FIX-119): it says its script is masked.
      ["masked again on read", maskScript(script, true).value],
      ["a condition", maskText(script)],
    ];
    for (const [field, masked] of fields) if (values.some((v) => masked.includes(v))) shown.push(`${field}: ${masked}`);
    // A line written now reads as it was written: masking it again changes nothing.
    assert.equal(maskLine(written).script, written.script, script);
  }
  assert.deepEqual(shown, []);
});
