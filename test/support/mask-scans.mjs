// FIX-002's scans stay linear (FIX-132): every new shape, and the test of one reading, which
// test/mask-linear-scans-1.test.js and test/mask-linear-scans-2.test.js run for two readings each (FIX-246).
import { test } from "node:test";
import { UNDER_COVERAGE, assertCostRatio } from "./timing.mjs";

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
// the same per character in both: up to 3 times on a busy machine. Quadratic work measured 12 to 42 times.
// On the test legs neither size is 64 KB (CHORE-010): there the heap's growth costs a character of some shapes about
// five times what it costs at 32 KB or at 128 KB, on every run (one run of `[REDACTED:secret] = '` collects the young
// generation seven times at 64 KB, none at 32 KB), which took the ratio against 2 KB to 368 to 393 times on a slow
// runner. At 4 KB, 128 KB, 512 KB and 2 MB a character costs the same. The coverage legs assert no ratio (FIX-151), so
// there the sizes stay 2 KB and 64 KB, and a file keeps the time it takes there.
const [small, large] = (UNDER_COVERAGE ? [1 << 11, 1 << 16] : [1 << 12, 1 << 17]).map((size) => shapes(filled(size), '"'.repeat(size / 4)));
const regexes = (size, unit) => `${filled(size)(unit)} gr.addEncodedQuery('u_tokenLIKEab cd')`;

/** The test that FIX-002's scans stay linear in `what`, the reading `mask`. */
export function scansStayLinear(what, mask) {
  test(`FIX-002's scans stay linear in ${what}: a character of each new shape costs about the same in 4 KB and in 128 KB, and in two megabytes of unclosed regular expressions`, () => {
    small.forEach((input, i) => assertCostPerCharacter(mask, input, large[i], 10, `${JSON.stringify(input.slice(0, 24))}…`));
    // The scans for the ends of unclosed regular expressions share a budget. Without it each reads on to SCAN_MAX: linear
    // too, so no two sizes tell it, but many times the work. So two megabytes of them are held against expressions that a
    // line break ends at once.
    assertCostPerCharacter(mask, regexes(1 << 15, "(/[\n"), regexes(1 << 21, "(/["), 4, "unclosed regular expressions");
  });
}
