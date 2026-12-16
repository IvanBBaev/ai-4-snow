// FIX-002's scans stay linear (FIX-132). In a file of its own, as its checks take most of the masking
// tests' time and the runner's --test-timeout counts for a whole file (FIX-136).
import { test } from "node:test";
import assert from "node:assert/strict";
import { maskLogLine, maskScript, maskText, maskUrl } from "../build/mask/index.js";
import { unionOf } from "../build/mask/text.js";
import { redactLogs } from "../build/redact.js";
import { assertCostRatio, assertLinear } from "./support/timing.mjs";

/** Every new shape of FIX-002's scans: `fill` repeats a text up to the size. */
const shapes = (fill, QUOTE_RUN) => [
  fill("'a' == "),
  fill("'a' + x + "),
  fill("1 == 2 "),
  `'${fill('a"')}`,
  fill("'a' == gs.getProperty("),
  fill("x.getValue('u_token', "),
  `u_tokenIN${fill("a,")}`,
  fill("u_tokenLIKEa^"),
  `u_token IN (${fill("'a', ")}`,
  fill("u_token IN ("),
  fill("token > "),
  fill("${a}://"),
  fill("${a}/"),
  fill("}/"),
  `https://h${fill("/token/x")}`,
  // The review's shapes: terms in one long literal, literals joined by +, escapes before quotes, slashes as %2F.
  `'${fill("u_token=a b^")}'`,
  fill("'u_tokenLIKEa b' "),
  fill("'u_tokenLIKE' + 'a' + "),
  fill("\\\\'u_token=a "),
  `https://h/token${fill("%2Fx")}`,
  // A run of quotes inside a value, whose quotes keptValue trims: a script's literal, a query's value, a URL's path and query.
  `password = 'x${QUOTE_RUN}x'`,
  `u_token=x${QUOTE_RUN}x^active=true`,
  `https://h/token/x${QUOTE_RUN}x?api_key=x${QUOTE_RUN}x`,
  // Quotes of both kinds for the literal reader, calls whose callee is read back, and names behind %2F in many segments.
  fill(`'"`),
  fill("x.foo('u_token', 'ABC', 'd', "),
  `https://h/${fill("a%2Ftoken%2Fx/")}`,
  // Later arguments joined by +, stray quotes before terms, and a term's value over many commas.
  fill("g_form.setValue('u_password', 'x', 'y' + "),
  fill(`/['"]/ 'u_tokenLIKEa b' `),
  fill(`"q='u_tokenLIKEa b'^`),
  // Closing quotes glued to field names again and again; comments and regular expressions.
  fill("' 'u_token="),
  fill("/* 'a */ // b\n"),
  fill("x = (/['\"]/ "),
  `x u_token=${fill("a,")}`,
  // Values that hold a quote of the other kind, from which reading goes on: glued terms in one long literal, terms
  // after `^` that run over comparisons; terms in comments; divisions after `++`.
  `'${fill('x "u_tokenLIKEa ')}'`,
  `'${fill('"u_tokenLIKE')}'`,
  `'${fill('^u_passwordLIKEp" then token == ')}'`,
  `"${fill("see 'u_tokenLIKEa'b ")}"`,
  fill("// a^u_tokenLIKEb c\n"),
  fill("/* a^u_tokenLIKEb */"),
  fill("a++ / (/["),
  // Values that their own quote opens, lists of them, values read again as names, markers compared.
  fill("^u_token='a' "),
  fill(`// x "u_token='`),
  fill("u_tokenIN'a', "),
  `x u_tokenIN${fill("'a', ")}`,
  fill("u_tokenLIKEa, "),
  // The `)` keeps this one long name from being a script by itself, so that a reading which parses short texts only
  // (FIX-118) takes the same way at both sizes.
  `${fill("u_tokenLIKEu_tokenLIKE")} )`,
  fill("u_token=atoken="),
  fill("atoken: "),
  fill(`${"[REDACTED:secret]"} = '`),
  fill(`u_tokenLIKE'a',"client_secret": `),
  fill("${protocol}://h/key/atoken: "),
  fill("https://h/key/a("),
  // Broken text: calls glued into compared operands after markers, URLs that took a name and its `=`, names in a
  // string's term values.
  fill("token=[REDACTED:secret] == r.setBasicAuth('u', 'x') "),
  fill("${protocol}://h/key/abcu_token='x'"),
  `'${fill("x u_tokenLIKEtoken: ")}'`,
  fill(`https://h/x/itemsu_token=agr.addEncodedQuery("u_api_keyINb")`),
  fill("'bob u_token=u_tokenLIKE'a' "),
  // An encoded query's terms holding URLs whose marker reads as a name; a webhook host's first segments.
  fill("u_e=${protocol}://h/key/atoken: b^"),
  fill("${protocol}://http-intake.logs.datadoghq.com/token/a "),
  // URLs whose last part took a name and an operator, or the value's start too; quotes glued to terms and values that
  // took a call's start, from which reading goes on.
  fill("${protocol}://h/key/abpassword=='c' "),
  fill("u_note=${protocol}://h/key/au_token=b c^"),
  `\${protocol}://h/key/${fill("u_tokenLIKEa=")}'x'`,
  fill("password=='r.setBasicAuth('u', 'x')"),
  fill("'u_tokenLIKEg_form.setValue('u_password', 'x', "),
  fill("user 'bobpassword=`'x',"),
  `'u_token=\`${fill("'x")}`,
  `'${fill("^u_token=a'b'c'd'e'f'g'h'i'j ")}`,
  // Strings that end in a secret name joined to values; what the released masking left in comments, each read for its
  // own quotes; a log line's misleading quotes.
  fill("var u = 'https://h/x?token=' + 'a'; "),
  fill("// x =[REDACTED:secret] ' a'\n"),
  fill("/* 'x */ y = 1 // [REDACTED:secret] == '/a' "),
  // Quoted URLs whose last part holds a secret-named parameter, each string's closing quote checked against the reading.
  fill("x = 'https://h/x?api_key=a&f=1' && current.u_token == 'b'; "),
  fill("var u = 'https://h/x?token=a'; "),
  // Strings that end in a secret name, joined to what follows by `+=`, `.concat(` or `,`, or by code that runs on, each
  // read for what follows over FOLLOW_MAX characters at most; values that start with `,` in a log line.
  fill(`u = 'client_secret=' += "a"; `),
  fill("x = 'token='.concat(a, 'b'); "),
  fill("gs.info('API token: ', 'a', "),
  fill("x = 'token=' + a + 'b' + "),
  fill(`x = 'token=' ${"+a".repeat(300)}\n`),
  fill("apiKey=,a "),
  // Lists of fields after an empty secret field, objects' keys after a label, comments after a statement's end, each
  // run of them looked through once for code after it.
  fill("token=,user=a,"),
  fill(`{"msg": "token:", "password": "a", `),
  fill("gs.info('API token: ' + t); /* n */ "),
  fill("gs.info('API token: ' + t); /* n "),
  // Unclosed `/*` with little else to read: each is looked for once, so a search per comment would show here.
  `'u_token=a' ${fill("/* ")} 'u_token=b'`,
  fill("gs.info('API token: ' + t); /* a */ // b\n"),
  fill("gs.info('API token: ' + t);//;//;//;//;//"),
  // Quoted empty terms before prose, each read on as B-250 read it; block comments left open before line comments.
  fill("x 'client_secret=' to a "),
  fill("gs.info('API token: ', t); /* a * / // b\n"),
  // What B-250's reading took, read again at a name that white space parts from its operator, or at a getter's call.
  fill('gs.warn("API token=", k); // var apiKey = "a"; '),
  fill('"client_secret=" a=1 (g.getValue("u_token") == "b") '),
  // `/` where a regular expression can start, each unclosed.
  `${fill("(/[")} gr.addEncodedQuery('u_tokenLIKEab cd')`,
];

/** Asserts that a character of `large` costs `mask` at most `most` times as much as one of `small`. */
const assertCostPerCharacter = (mask, small, large, most, what) =>
  assertCostRatio(
    () => mask(small),
    () => mask(large),
    (most * large.length) / small.length,
    `${what}, ${large.length} characters against ${small.length}`,
  );

const filled = (size) => (unit) => unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
// The small size is well over every fixed limit of the scans (SCAN_MAX, 512, is the longest), so linear work costs about
// the same per character in both: up to 4 times, 8 on a busy machine. Quadratic work measured 17 to 47 times.
const [small, large] = [1 << 11, 1 << 16].map((size) => shapes(filled(size), '"'.repeat(size / 4)));
const regexes = (size, unit) => `${filled(size)(unit)} gr.addEncodedQuery('u_tokenLIKEab cd')`;

for (const [what, mask] of [
  ["a text", (text) => maskText(text)],
  ["an encoded query", (text) => maskText(text, "query")],
  ["a log line", (text) => redactLogs([text])],
  ["a URL", (text) => maskUrl(text)],
])
  test(`FIX-002's scans stay linear in ${what}: a character of each new shape costs about the same in 2 KB and in 64 KB, and in two megabytes of unclosed regular expressions`, () => {
    small.forEach((input, i) => assertCostPerCharacter(mask, input, large[i], 10, `${JSON.stringify(input.slice(0, 24))}…`));
    // The scans for the ends of unclosed regular expressions share a budget. Without it each reads on to SCAN_MAX: linear
    // too, so no two sizes tell it, but many times the work. So two megabytes of them are held against expressions that a
    // line break ends at once.
    assertCostPerCharacter(mask, regexes(1 << 15, "(/[\n"), regexes(1 << 21, "(/["), 4, "unclosed regular expressions");
  });

test("a script or a condition that parses and names a secret is read as code and as a log line in time linear in its length, and no value glued to code shows (FIX-144)", () => {
  // Statements with a value glued to the call after it and a term in a call's argument; each value its own.
  const unit = (i) =>
    `u_api_key=Zq7m${i.toString(36)}qgr.addEncodedQuery("u_secret=Zq7n${i.toString(36)}q^active=true");\nu_token=Zq7o${i.toString(36)}qgr.query();\n`;
  const input = (size) => {
    let text = "";
    for (let i = 0; text.length + unit(i).length <= size; i++) text += unit(i);
    return text;
  };
  // Both sizes are parsed (MAX_PARSED in src/mask/broken.ts: a script up to 256 KB, a condition up to 16 KB). The masking
  // keeps the last text it parsed, so another one comes between two runs of the same.
  for (const [what, mask, sizes] of [
    ["the journal's script", (text) => maskScript(text).value, [1 << 12, 1 << 17]],
    ["a condition", (text) => maskText(text), [1 << 10, 1 << 14]],
  ]) {
    const masked = assertLinear((text) => (mask("x"), mask(text)), input, sizes, 10, what);
    assert.doesNotMatch(masked, /Zq7[mno][0-9a-z]+q/, `${what}: a value shows`);
  }
});

test("the merge of the readings is linear in the text: many markers, text that repeats, long code between values, and parts that the engine's own search reads in quadratic time (FIX-144)", () => {
  const repeat = (unit) => (size) => {
    let text = "";
    for (let i = 0; text.length + unit(i).length <= size; i++) text += unit(i);
    return text;
  };
  // A value's halves apart, so that no committed line looks like a credential.
  const same = ["Zq7m", "mq"].join("");
  const shapes = {
    "many markers": repeat((i) => `var token = 'Zq7m${i.toString(36)}q'; gs.info("api_key: Zq7n${i.toString(36)}q");\n`),
    "text that repeats": repeat(() => `var token = '${same}'; password=${same}gr.query();\n`),
    "long code between values": repeat((i) => `var token = 'Zq7m${i.toString(36)}q';\n${"y = gr.getValue('state') + 1;\n".repeat(12)}`),
  };
  // The masking keeps the last text it parsed, so another one comes between two runs of the same.
  for (const [name, input] of Object.entries(shapes))
    for (const [what, mask, sizes] of [
      ["the journal's script", (text) => maskScript(text).value, [1 << 12, 1 << 17]],
      ["a condition", (text) => maskText(text), [1 << 10, 1 << 14]],
    ]) {
      const masked = assertLinear((text) => (mask("x"), mask(text)), input, sizes, 10, `${name} as ${what}`);
      assert.doesNotMatch(masked, /Zq7[mn][0-9a-z]+q/, `${name} as ${what}: a value shows`);
    }
  // A part between markers of the form `a…aba…a` among `a`s: the engine's indexOf and lastIndexOf take time in its
  // length for each place they try, so a text of 256 KB took seconds.
  const adversarial = (size) => {
    const part = `${"a".repeat(size / 8)}b${"a".repeat(size / 8)}`;
    return [`x${"a".repeat(size / 2)}${part}y`, `x[REDACTED:secret]${part}[REDACTED:secret]y`];
  };
  assertLinear(([text, masked]) => unionOf(text, [masked]), adversarial, [1 << 12, 1 << 18], 10, "the union of readings");
});

test("a long name-like literal in a secret's call is masked in time linear in its length, in every reading (FIX-147)", () => {
  const fill = (unit) => (size) => unit.repeat(Math.ceil(size / unit.length));
  const shapes = {
    "a name that never ends": (size) => `token = gs.info('${fill("abc.d-e")(size)}')`,
    "names, each longer than the cap": (size) => `token = gs.info('${fill(`${"a".repeat(70)} `)(size)}')`,
  };
  for (const [name, input] of Object.entries(shapes))
    for (const [what, mask, sizes] of [
      ["the journal's script", (text) => maskScript(text).value, [1 << 13, 1 << 17]],
      ["a condition", (text) => maskText(text), [1 << 10, 1 << 14]],
      ["a log line", (text) => maskLogLine(text).value, [1 << 13, 1 << 17]],
    ])
      assertLinear((text) => (mask("x"), mask(text)), input, sizes, 10, `${name} as ${what}`);
});

test("a secret's value after a group, and a literal read by its shape, are masked in time linear in the text, in every reading (FIX-148)", () => {
  const fill = (unit) => (size) => unit.repeat(Math.ceil(size / unit.length));
  const shapes = {
    "groups that never close": (size) => fill("token=(")(size),
    "groups nested in a call": (size) => `token = abc(${fill("(a,'b')+")(size)}`,
    "names, each followed by a group": (size) => fill("token = (x) + 'a1b2' + ")(size),
    "a long bare value": (size) => `token = (x)${"ab12".repeat(Math.ceil(size / 4))}`,
    "one literal of random runs": (size) => `x = '${fill("Zq7Kx9wLm2 ")(size)}'`,
    "operators and spaces": (size) => `token${" =".repeat(Math.ceil(size / 2))}`,
    "escaped double quotes": (size) => fill('\\"')(size),
    "escaped single quotes": (size) => fill("\\'")(size),
    "escaped backticks": (size) => fill("\\`")(size),
    "unclosed quotes after a secret's name": (size) => `token = (x) + ${fill("'a")(size)}`,
  };
  for (const [name, input] of Object.entries(shapes))
    for (const [what, mask, sizes] of [
      ["the journal's script", (text) => maskScript(text).value, [1 << 12, 1 << 15]],
      ["a condition", (text) => maskText(text), [1 << 10, 1 << 13]],
      ["a log line", (text) => maskLogLine(text).value, [1 << 12, 1 << 15]],
    ])
      assertLinear((text) => (mask("x"), mask(text)), input, sizes, 10, `${name} as ${what}`);
});

test("a literal compared in a secret's value is masked in time linear in the text, in every reading (FIX-149)", () => {
  const fill = (unit) => (size) => unit.repeat(Math.ceil(size / unit.length));
  const shapes = {
    "comparisons in one value": (size) => `token = ${fill("x == 'a1b2c3' || ")(size)}`,
    "names, each followed by a comparison": (size) => fill("token = a != 'ab12' ? b : c\n")(size),
    "a long literal compared": (size) => `token = x === '${fill("hello world ")(size)}'`,
    "unclosed quotes after a comparison": (size) => `token = x == ${fill("'a")(size)}`,
    "unclosed double quotes after names": (size) => fill(`token = f(x) == "a `)(size),
    "operators and spaces": (size) => `token${" ==".repeat(Math.ceil(size / 3))}`,
    "getter keys of a secret's name": (size) => fill("current.getValue('u_token') == ")(size),
    "escaped double quotes": (size) => `token = x == ${fill('\\"')(size)}`,
    "escaped single quotes": (size) => `token = x == ${fill("\\'")(size)}`,
    "escaped backticks": (size) => `token = x == ${fill("\\`")(size)}`,
    "closers and openers": (size) => `token = ${fill(") == (")(size)}`,
    "newlines in a value": (size) => `token = x\n${fill("\n  ? a == 'b1c2d3'")(size)}`,
  };
  for (const [name, input] of Object.entries(shapes))
    for (const [what, mask, sizes] of [
      ["the journal's script", (text) => maskScript(text).value, [1 << 12, 1 << 15]],
      ["a condition", (text) => maskText(text), [1 << 10, 1 << 13]],
      ["a log line", (text) => maskLogLine(text).value, [1 << 12, 1 << 15]],
    ])
      assertLinear((text) => (mask("x"), mask(text)), input, sizes, 10, `${name} as ${what}`);
});
