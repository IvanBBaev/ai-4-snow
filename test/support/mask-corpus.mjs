// Generated texts with planted values for the masking's tests and measurements (FIX-144, FIX-145): FIX-002's glued
// pieces, the review's encoded queries in a call's argument, and its getter-compared and ternary families. Each generator is seeded: the same seed gives the same texts, each
// with the values planted in it. Every value is made at run time, so no file holds one.

/** The values of `values` that `masked` shows. */
export const showing = (masked, values) => values.filter((value) => masked.includes(value));

/** The tests' seeded random numbers in [0, 1). */
export function mulberry32(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * FIX-002's generator of glued pieces (gluedfrag) and the family of pieces glued with `^` and `)` (FIX-118's draft), as
 * FIX-002 measured them: per seed and family, the same texts, each with its planted values. `targeted`: the value stands
 * where a rule finds it; a bare literal between statements stands where none does. `gluedlog`: gluedfrag's pieces with
 * a secret in a call's log-style argument (`gs.info('<name>: <value>')`, also JSON), the review's round 2.
 */
export function gluedPieces(seed, family) {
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
    gluedlog: () => {
      const secret = () =>
        pick([
          () => `var ${pick(SNAME)} = ${lit()};`,
          () => `current.${pick(UNAME)} = '${V()}';`,
          () => `if (current.${pick(UNAME)} == '${V()}') x = 1;`,
          () => `r.setBasicAuth('admin', '${V()}');`,
          () => `gr.addEncodedQuery('${pick(UNAME)}=${V()}^active=true');`,
          () => `gr.${pick(UNAME)} = '${V()}';`,
          () => `gs.info('${pick(SNAME)}: ${V()}');`,
          () => `gs.info("${pick(SNAME)}=${V()}");`,
          () => `gs.info('{"${pick(SNAME)}":"${V()}"}');`,
          () => `x.y('${pick(SNAME)}: ${V()}');`,
        ])();
      const plain = (q = Q()) =>
        pick([
          () => `var count = ${int(100)};`,
          () => `gs.info(${q}done${q});`,
          () => `gr.query();`,
          () => `if (gr.next()) { y = 2; }`,
          () => `var name = ${q}${U()}${q};`,
        ])();
      const opening = (q = Q()) =>
        pick([() => `${q}https://${HOST()}/v1/items?api_key=${q}`, () => `${q}API token: ${q}`, () => `${q}password: ${q}`, () => `${q}${pick(UNAME)}=${q}`])();
      const parts = [];
      for (let i = 0, k = 2 + int(3); i < k; i++)
        parts.push(pick([() => secret(), () => plain(), () => opening(), () => `${pick(SNAME)}=`, () => lit(), () => `${pick(UNAME)}=${V()}`])());
      return parts.join("");
    },
  };
  return () => {
    values = [];
    const text = families[family]();
    return { text, values };
  };
}

/** Compound assignments (FIX-145). */
const COMPOUND_OPS = [" += ", " -= ", " ||= ", " ??= ", " &&= ", " |= ", "+="];

/** A value compared with a getter of a secret-named property or field (FIX-145, FIX-149), a ternary's condition or not. */
function getterCompared(V, pick, q = pick(["'", '"'])) {
  const getter = pick(["gs.getProperty", "current.getValue", "gr.getValue", "current.getDisplayValue"]);
  const name = pick(["x.api_key", "x_acme.api_key", "u_token", "u_password", "u_client_secret"]);
  return `${getter}(${q}${name}${q}) ${pick(["==", "===", "!=", "!=="])} ${q}${V()}${q}${pick([" ? a : b", "", " && y", " ? '' : x"])}`;
}

/**
 * The review's getter-compared family (round 2, FIX-145): a statement whose value, after `=` or a compound assignment to a
 * secret-named name, compares a planted value with a getter of a secret-named property or field; one to three of them,
 * apart or glued. Every value is planted where a rule should find it.
 */
export function getterCompare(seed) {
  const random = mulberry32(seed);
  const int = (n) => Math.floor(random() * n);
  const pick = (xs) => xs[int(xs.length)];
  let k = seed * 100000;
  let values = [];
  const V = () => {
    const v = `Zq7${(k++).toString(36)}x${pick(["aB", "cD", "eF", "gH"])}${int(1000)}`;
    values.push(v);
    return v;
  };
  const lhs = () => pick(["token", "password", "var api_key", "current.u_token", "this.secret", "credential", "x.u_api_key"]);
  const op = () => pick([" = ", " += ", " -= ", " ||= ", " ??= ", " &&= ", " |= ", "+="]);
  return () => {
    values = [];
    let text = "";
    for (let i = 0, n = 1 + int(3); i < n; i++) {
      if (i > 0) text += pick(["\n", "; ", ";", ""]);
      text += `${lhs()}${op()}${getterCompared(V, pick)}${pick([";", ""])}`;
    }
    return { text, values };
  };
}

/**
 * The review's ternary family (FIX-145, round 1's F145-1): a statement whose value, after `=` or a compound assignment to
 * a secret-named name, is a ternary or holds one (`fn(<ternary>)`, `x + (<ternary>)`). Its condition joins one to three
 * tests with `&&` or `||`, also in brackets: comparisons, `in`, `instanceof`, `typeof`, a bare name, a call; each branch
 * is a literal, a name, a call, an array, an object or another ternary. One to three statements, apart or glued. Values
 * come in the five shapes of queryArguments. `targeted` false: every value is planted; true: only in the branches of a
 * ternary whose condition holds no secret-named operand, where FIX-145's rule finds it, the same shapes standing unplanted
 * in the branches of one whose condition does (`current.u_token != '' ? fn('<value>') : z`) and in conditions.
 */
export function ternaryBranches(seed, targeted = false) {
  const random = mulberry32(seed);
  const int = (n) => Math.floor(random() * n);
  const pick = (xs) => xs[int(xs.length)];
  const chance = (p) => random() < p;
  const AL = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const LOW = "abcdefghijkmnpqrstuvwxyz";
  const al = (n) => Array.from({ length: n }, () => AL[int(AL.length)]).join("");
  const letters = (n, size) => Array.from({ length: size }, (_, i) => LOW[Math.floor(n / 24 ** (size - 1 - i)) % 24]).join("");
  let k = seed * 100000;
  let values = [];
  const shaped = () => {
    const n = k++;
    const shape = pick(["mixed", "mixed", "hex", "lower", "digits", "b64"]);
    if (shape === "mixed") return `Zq7${n.toString(36)}x${al(4)}`;
    if (shape === "hex") return `a1${(n * 7919 + 1000003).toString(16)}e4c9${int(4096).toString(16)}f`;
    if (shape === "lower") return `qzv${letters(n, 6)}${letters(int(1e6), 3)}`;
    if (shape === "digits") return `${918273645 + 7 * n}`;
    return `Mz${n.toString(36)}Q${al(3)}+${al(2)}/${al(3)}=`;
  };
  const V = () => {
    const v = shaped();
    values.push(v);
    return v;
  };
  const lhs = () => pick(["var password", "token", "var api_key", "current.u_password", "this.secret", "credential", "var pwd", "x.u_api_key"]);
  const op = () => pick([" = ", " = ", " = ", "=", " += ", " ||= ", " ??= "]);
  const name = () => pick(["x", "y", "this.ok", "opts.value", "gr.name", "a.b"]);
  const test = () =>
    pick([
      () => `${name()} != null`,
      () => `${name()} != ''`,
      () => `${name()} !== undefined`,
      () => `${name()}.length > 0`,
      () => `!${name()}`,
      () => `${name()} === 'a'`,
      () => `typeof ${name()} === 'string'`,
      () => `'k' in ${name()}`,
      () => `${name()} in obj`,
      () => `${name()} instanceof Y`,
      () => `fn(${name()})`,
      () => name(),
      () => `gs.nil(${name()})`,
    ])();
  const secretTest = () =>
    pick([
      () => "current.u_token != ''",
      () => `gs.getProperty('x.api_key') == '${(targeted ? shaped : V)()}'`,
      () => "current.u_password",
      () => "password != null",
    ])();
  const condition = (secret) => {
    const tests = Array.from({ length: 1 + int(3) }, test);
    if (secret) tests[int(tests.length)] = secretTest();
    const joined = tests.join(pick([" && ", " || "]));
    return chance(0.3) ? `(${joined})` : joined;
  };
  const branch = (planted, depth = 0) => {
    const v = planted ? V : shaped;
    const q = pick(["'", '"']);
    return pick([
      () => `${q}${v()}${q}`,
      () => `${q}${v()}${q}`,
      () => name(),
      () => `fn(${q}${v()}${q})`,
      () => `gs.getProperty('x.y', ${q}${v()}${q})`,
      () => `String(${q}${v()}${q})`,
      () => `[${q}${v()}${q}]`,
      () => `['a', ${q}${v()}${q}]`,
      () => `{ k: ${q}${v()}${q} }`,
      () => `{ "k": "${v()}" }`,
      () => (depth > 0 ? name() : `${name()} ? ${branch(planted, 1)} : ${branch(planted, 1)}`),
    ])();
  };
  const ternary = () => {
    const secret = chance(0.25);
    const planted = !targeted || !secret;
    return `${condition(secret)} ? ${branch(planted)} : ${branch(planted)}`;
  };
  const value = () => pick([ternary, ternary, ternary, () => `fn(${ternary()})`, () => `x + (${ternary()})`])();
  return () => {
    values = [];
    let text = "";
    for (let i = 0, n = 1 + int(3); i < n; i++) {
      if (i > 0) text += pick(["\n", "; ", ";", ""]);
      text += `${lhs()}${op()}${value()}${pick([";", ""])}`;
    }
    return { text, values };
  };
}

/**
 * The review's encoded queries in a call's argument (round 2): statements whose value after a secret's name is a call,
 * an element or a parenthesis holding an encoded query (`var token = gr.addEncodedQuery('u_token=<value>^…')`), between
 * other statements, glued or apart. Values come in five shapes: mixed letters, hex, lower case, digits and base64.
 * `targeted` false: every value is planted, also where no rule looks (`x = '<value>'`); true: only where a rule should
 * find it, the same shapes standing unplanted elsewhere. `compound` (FIX-145): compound assignments join the operators, and a
 * value compared with a getter (`gs.getProperty('x.api_key') == '<value>' ? a : b`) the chains; without it the draw is
 * FIX-144's.
 */
export function queryArguments(seed, targeted, { compound = false } = {}) {
  const random = mulberry32(seed);
  const int = (n) => Math.floor(random() * n);
  const pick = (xs) => xs[int(xs.length)];
  const chance = (p) => random() < p;
  const AL = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const LOW = "abcdefghijkmnpqrstuvwxyz";
  const al = (n) => Array.from({ length: n }, () => AL[int(AL.length)]).join("");
  const letters = (n, size) => Array.from({ length: size }, (_, i) => LOW[Math.floor(n / 24 ** (size - 1 - i)) % 24]).join("");
  let k = seed * 100000;
  let values = [];
  const shaped = () => {
    const n = k++;
    const shape = pick(["mixed", "mixed", "hex", "lower", "digits", "b64"]);
    if (shape === "mixed") return `Zq7${n.toString(36)}x${al(4)}`;
    if (shape === "hex") return `a1${(n * 7919 + 1000003).toString(16)}e4c9${int(4096).toString(16)}f`;
    if (shape === "lower") return `qzv${letters(n, 6)}${letters(int(1e6), 3)}`;
    if (shape === "digits") return `${918273645 + 7 * n}`;
    return `Mz${n.toString(36)}Q${al(3)}+${al(2)}/${al(3)}=`;
  };
  const V = () => {
    const v = shaped();
    values.push(v);
    return v;
  };
  const U = shaped;
  const SN = [
    "password",
    "token",
    "api_key",
    "apiKey",
    "client_secret",
    "access_token",
    "secret",
    "pwd",
    "passphrase",
    "private_key",
    "u_token",
    "userPass",
    "credential",
    "sessionToken",
    "x_api_key",
  ];
  const UN = ["u_password", "u_token", "u_api_key", "u_client_secret", "u_secret"];
  const FIELD = ["active", "state", "sys_id", "name", "u_x", "priority", "caller_id.name"];
  const QUOTES = ["'", '"', "`"];
  const OP = ["=", " = ", "==", " == ", "===", " != ", ": ", ":", ...(targeted ? [] : [" || ", " && "]), ...(compound ? COMPOUND_OPS : [])];
  const QUERY_OP = ["=", "!=", "LIKE", "STARTSWITH", "IN", ">=", "NOT LIKE", "ENDSWITH", "NOT IN", "<"];
  const CALLEES = [
    "gr.addEncodedQuery",
    "gr.get",
    "gs.getProperty",
    "String",
    "encodeURIComponent",
    "new GlideRecord",
    "gr.addQuery",
    "x.y.z",
    "fn",
    "GlideStringUtil.base64Encode",
    ...(targeted ? [] : ["gs.base64Encode"]),
    "decodeURIComponent",
  ];
  const query = () => {
    const terms = [];
    let secret = false;
    for (let i = 0, n = 1 + int(4); i < n; i++) {
      if (chance(0.5)) {
        secret = true;
        terms.push(`${pick(UN)}${pick(QUERY_OP)}${V()}`);
      } else terms.push(`${pick(FIELD)}${pick(QUERY_OP)}${targeted && chance(0.3) ? U() : pick(["true", "1", "abc", "x y"])}`);
    }
    if (!secret) terms.push(`${pick(UN)}${pick(QUERY_OP)}${V()}`);
    let text = terms.join(pick(["^", "^OR", "^NQ", "^"]));
    if (chance(0.2)) text = `${pick(["^", "OR", ""])}${text}`;
    if (!targeted && chance(0.15)) text += pick([() => ` password: ${V()}`, () => `,${V()}`, () => `@${V()}`, () => ` token=${V()}`])();
    return text;
  };
  const chain = () => {
    const name = pick(SN);
    const lhs = pick([`var ${name}`, name, `current.${pick(UN)}`, `this.${name}`, ...(targeted ? [] : [name]), `if (${name}`]);
    const op = pick(OP);
    const pre = targeted ? (chance(0.2) ? pick(["x + ", "("]) : "") : chance(0.3) ? pick(["current.u_x || ", "x + ", "!", "("]) : "";
    const q = pick(QUOTES);
    if (compound && chance(0.3)) return `${lhs}${op}${pre}${getterCompared(V, pick, q)}`;
    const inner = chance(0.2)
      ? `map[${q}${query()}${q}]`
      : chance(0.5)
        ? `${pick(CALLEES)}(${q}${query()}${q})`
        : `${pick(CALLEES)}(${q}${query()}${q}, ${q}${V()}${q})`;
    const post = targeted
      ? pick(["", "", ".trim()", " in y", " instanceof Y", ".toString()", ")"])
      : pick([
          () => "",
          () => "",
          () => ".trim()",
          () => ` || ${q}${V()}${q}`,
          () => " in y",
          () => " instanceof Y",
          () => " ? 1 : 2",
          () => ".toString()",
          () => ")",
          () => ` + '${V()}'`,
        ])();
    return `${lhs}${op}${pre}${inner}${post}`;
  };
  const other = targeted
    ? () =>
        pick([
          () => `var count = ${int(100)};`,
          () => "gr.query();",
          () => "if (gr.next()) { y = 2; }",
          () => "gs.info('done');",
          () => `x = '${U()}';`,
          () => `if (current.${pick(UN)} == '${V()}') y();`,
          () => `if ('${V()}' == current.${pick(UN)}) y();`,
          () => `// ${pick(SN)}: ${V()}`,
          () => `/* ${pick(SN)}=${V()} */`,
          () => `r.setBasicAuth('admin', '${V()}');`,
          () => `var u = 'https://api.example.com/v1?api_key=${V()}&x=1';`,
          () => `r.setEndpoint('https://api.example.com/token/${V()}/items');`,
          () => `var o = {"${pick(SN)}": "${V()}"};`,
          () => `var ${pick(SN)} = '${V()}';`,
          () => `${pick(SN)} = ${V()};`,
          () => `var ${pick(SN)} = gs.getProperty('x.y', '${V()}');`,
          () => `gr.addEncodedQuery('${query()}');`,
          () => `current.${pick(UN)} = '${V()}';`,
          () => `${pick(UN)}=${V()}`,
          () => `gr.addQuery('${pick(UN)}', '${V()}');`,
        ])()
    : () =>
        pick([
          () => `var count = ${int(100)};`,
          () => "gr.query();",
          () => "if (gr.next()) { y = 2; }",
          () => "gs.info('done');",
          () => `x = ${V()};`,
          () => `x = '${V()}';`,
          () => `if (current.${pick(UN)} == '${V()}') y();`,
          () => `// ${pick(SN)}: ${V()}`,
          () => `/* ${pick(SN)}=${V()} */`,
          () => `/${pick(SN)}=${V()}/.test(s);`,
          () => `r.setBasicAuth('admin', '${V()}');`,
          () => `var u = 'https://api.example.com/v1?api_key=${V()}&x=1';`,
          () => `var t = \`Bearer ${V()}${V()}\`;`,
          () => `var o = {"${pick(SN)}": "${V()}"};`,
          () => `gs.info(${pick(SN)} + ' ' + '${V()}');`,
          () => `var ${pick(SN)} = '${V()}';`,
          () => `gr.addEncodedQuery('${query()}');`,
        ])();
  return () => {
    values = [];
    let text = "";
    for (let i = 0, n = 1 + int(4); i < n; i++) {
      if (i > 0) text += pick(["\n", ";\n", "; ", " ", ";", ""]);
      text += chance(targeted ? 0.5 : 0.6) ? chain() : other();
    }
    return { text, values };
  };
}

/**
 * A secret's value that stands after a group or after a call whose argument holds a query (FIX-148): `pwd=abc("…NQu_tokenSTARTSWITH<value>");
 * token=("^")+'<value>'`, `sessionToken = abc('activeNOTu_api_key>x')<value>`, `token = (x) + <value>`. The values are digits, lower-case
 * letters or mixed (`kinds`), made at run time. `values` are all that a reading must hide.
 */
export function afterGroup(seed, kinds = ["digits", "lower", "mixed"]) {
  const random = mulberry32(seed);
  const int = (n) => Math.floor(random() * n);
  const pick = (xs) => xs[int(xs.length)];
  const LOW = "abcdefghijkmnpqrstuvwxyz";
  let k = seed * 1000;
  const value = () => {
    const n = k++;
    const kind = pick(kinds);
    if (kind === "digits") return `${918273645 + 7 * n}`;
    if (kind === "lower") return `qzv${[...Array(5)].map((_, i) => LOW[Math.floor((n + 3 * i) / (i + 1)) % 24]).join("")}k${LOW[n % 24]}`;
    return `Zq7${n.toString(36)}x${LOW[n % 24].toUpperCase()}w${int(90) + 10}`;
  };
  const NAMES = ["token", "pwd", "password", "sessionToken", "api_key", "client_secret", "u_token", "access_token"];
  const OPS = ["=", " = ", ": ", "==", " === ", "!="];
  const CALLEES = ["abc", "gs.getProperty", "String", "x.y.z", "decodeURIComponent"];
  const LITERALS = ["^", "active=true", "x", "a b"];
  const quote = () => pick(["'", '"']);
  return () => {
    const values = [];
    const V = () => {
      const v = value();
      values.push(v);
      return v;
    };
    const q = quote();
    const group = () => {
      const kind = int(4);
      const lit = pick(LITERALS);
      if (kind === 0) return `(${q}${lit}${q})`;
      if (kind === 1) return `(x)`;
      if (kind === 2) return `${pick(CALLEES)}(${q}activeNOT^NQu_tokenSTARTSWITH${V()}${q})`;
      return `${pick(CALLEES)}(${q}activeNOTu_api_key>x${q})`;
    };
    const tail = () => {
      const joiner = pick(["", "", " + ", "+", " || "]);
      const t = quote();
      const operand = int(2) === 0 ? `${t}${V()}${t}` : V();
      return `${joiner}${operand}`;
    };
    const statement = () => `${pick(NAMES)}${pick(OPS)}${group()}${tail()}`;
    const parts = [statement()];
    if (int(2) === 0) parts.unshift(`pwd=abc(${q}activeNOT^NQu_tokenSTARTSWITH${V()}${q})`);
    if (int(3) === 0) parts.push(`gs.info(${q}done${q})`);
    return { text: parts.join(pick(["; ", ";\n", " "])), values };
  };
}

/**
 * A literal compared with an operand in a secret's value (FIX-149): `var token = gs.getProperty('x.api_key') == '<value>' ? a : b`,
 * also `===`, `!=`, `!==`, the literal first, `current.getValue('u_token')` as the operand, after `=`, `:` and every compound
 * assignment. The values are digits, lower-case letters or mixed, made at run time. `values` are all that a reading must hide.
 */
export function comparedLiteral(seed) {
  const random = mulberry32(seed);
  const int = (n) => Math.floor(random() * n);
  const pick = (xs) => xs[int(xs.length)];
  const LOW = "abcdefghijkmnpqrstuvwxyz";
  let k = seed * 1000;
  const value = () => {
    const n = k++;
    const kind = pick(["digits", "lower", "mixed"]);
    if (kind === "digits") return `${918273645 + 7 * n}`;
    if (kind === "lower") return `qzv${[...Array(5)].map((_, i) => LOW[Math.floor((n + 3 * i) / (i + 1)) % 24]).join("")}k${LOW[n % 24]}`;
    return `Zq7${n.toString(36)}x${LOW[n % 24].toUpperCase()}w${int(90) + 10}`;
  };
  const NAMES = ["token", "pwd", "password", "sessionToken", "api_key", "client_secret", "u_token", "access_token"];
  const OPS = ["=", " = ", ": ", "+=", " -= ", "*=", " ||= ", " &&= ", " ??= ", " <<= ", ">>>=", " **= ", "%=", " |= "];
  const COMPARE = ["==", " === ", " != ", "!==", " == "];
  const OPERANDS = [
    "gs.getProperty('x.api_key')",
    "current.getValue('u_token')",
    "current.u_token",
    "getToken()",
    "x",
    "(a + b)",
    "gr.getValue('password').trim()",
  ];
  const TAILS = ["", " ? a : b", " ? 'ok' : 'no'", " || y", ";", ";\n", " && z", "\n  ? a\n  : b"];
  return () => {
    const values = [];
    const q = pick(["'", '"']);
    const V = () => {
      const v = value();
      values.push(v);
      return `${q}${v}${q}`;
    };
    const one = () => {
      const operand = pick(OPERANDS);
      const compare = pick(COMPARE);
      const comparison = int(3) === 0 ? `${V()}${compare}${operand}` : `${operand}${compare}${V()}`;
      const more = int(3) === 0 ? ` || ${pick(OPERANDS)}${pick(COMPARE)}${V()}` : "";
      return `${pick(["var ", "", "let "])}${pick(NAMES)}${pick(OPS)}${comparison}${more}${pick(TAILS)}`;
    };
    const parts = [one()];
    if (int(2) === 0) parts.push(`gs.info(${q}done${q}); count = n == ${q}hello${q}`);
    return { text: parts.join(pick(["; ", ";\n", "\n"])), values };
  };
}

/**
 * FIX-207's family: a ternary in a secret's value whose branches hold a literal, a call's literal argument or a number, with
 * a condition that has `/` as a division or a regex or that names a secret or none, and a literal joined by `+` to a
 * masked one. The values are digits, lower-case letters or mixed, made at run time. `values` are all that a reading must hide.
 */
export function ternarySecrets(seed) {
  const random = mulberry32(seed);
  const int = (n) => Math.floor(random() * n);
  const pick = (xs) => xs[int(xs.length)];
  const LOW = "abcdefghijkmnpqrstuvwxyz";
  let k = seed * 1000;
  const value = () => {
    const n = k++;
    const kind = pick(["digits", "lower", "mixed"]);
    if (kind === "digits") return `${918273645 + 7 * n}`;
    if (kind === "lower") return `qzv${[...Array(5)].map((_, i) => LOW[Math.floor((n + 3 * i) / (i + 1)) % 24]).join("")}k${LOW[n % 24]}`;
    return `Zq7${n.toString(36)}x${LOW[n % 24].toUpperCase()}w${int(90) + 10}`;
  };
  const NAMES = ["token", "pwd", "password", "sessionToken", "api_key", "client_secret", "u_token"];
  const CONDITIONS = [
    "current.u_token != ''",
    "x",
    "a / b > 2",
    "a / b > c / d",
    "/ab+c/.test(x)",
    "/[/]x/i.test(y) && z",
    "n++ / 2 > m",
    "gs.getProperty('x.api_key') == ''",
    "(a + b) / 2",
    "x.length > 3 && y",
    "'a/b'.length / 2",
  ];
  const PLAIN = ["hello there", "not ready", "active=true", "fallback"];
  return () => {
    const values = [];
    const q = pick(["'", '"']);
    const lit = (v) => `${q}${v}${q}`;
    const secret = () => {
      const v = value();
      values.push(v);
      return v;
    };
    const branch = () => {
      switch (int(5)) {
        case 0:
          return lit(secret());
        case 1:
          return `fn(${lit(secret())})`;
        case 2: {
          const v = secret();
          return /^\d+$/.test(v) ? v : lit(v);
        }
        case 3:
          return lit(pick(PLAIN));
        default:
          return pick(["z", "0", "null", "a.b"]);
      }
    };
    const ternary = () => `${pick(CONDITIONS)} ? ${branch()} : ${int(4) === 0 ? `(${pick(CONDITIONS)} ? ${branch()} : ${lit(secret())})` : branch()}`;
    const joined = () => `${lit(pick(["u_token=", "https://x?token=", "a"]))} + ${lit(secret())} + ${lit(pick(PLAIN))}`;
    const one = () =>
      `${pick(["var ", "", "let "])}${pick(NAMES)}${pick([" = ", "=", ": "])}${int(4) === 0 ? joined() : ternary()}${pick(["", ";", ";\n", " || y"])}`;
    const parts = [one()];
    if (int(2) === 0) parts.push(`var label = ready ? ${q}hello there${q} : ${q}not ready${q}; gs.info(${q}done${q})`);
    return { text: parts.join(pick(["; ", ";\n", "\n"])), values };
  };
}

/** FIX-283's forms: a braced password with quotes or glued text, and a cookie list after a pair; per seed, a text and its planted values. */
export function bracedAndCookieForms(seed) {
  const rnd = mulberry32(seed);
  const int = (n) => Math.floor(rnd() * n);
  const pick = (xs) => xs[int(xs.length)];
  const AL = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ";
  const word = (n) => Array.from({ length: n }, () => AL[int(AL.length)]).join("");
  const values = [];
  const v = () => {
    const x = `Zq${word(5)}${int(90) + 10}${word(3)}`;
    values.push(x);
    return x;
  };
  const forms = [
    () => `${pick(["password", "pwd", "Password"])}={${v()}${pick(["'", '"', ";"])}${v()}}${pick(["", "tail" + word(3)])} ${pick(["", "next=1"])}`,
    () => `Cookie: ${word(3)}=${v()}, ${word(4)}=${v()}`,
    () => `{"Cookie": "${word(3)}=${v()}", ${word(4)}=${v()}}`,
  ];
  const text = forms[int(forms.length)]();
  return { text, values };
}

/**
 * FIX-241's shapes, each beside a planted value: prose that names a secret in a call's literal on the line after a secret's
 * name, a JSON literal a reading masked in part (a key shaped as an AWS access key id, also planted), the key of
 * `gs.getProperty('…')` with a property name's shape, and a 40-hex commit id after the word `commit`. Per seed, a text, its
 * planted values and the parts that print as written (`kept`).
 */
export function narrowedShapes(seed) {
  const rnd = mulberry32(seed);
  const int = (n) => Math.floor(rnd() * n);
  const pick = (xs) => xs[int(xs.length)];
  const AL = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ";
  const word = (n) => Array.from({ length: n }, () => AL[int(AL.length)]).join("");
  const values = [];
  const v = () => {
    const x = `Zq${word(5)}${int(90) + 10}${word(3)}`;
    values.push(x);
    return x;
  };
  const aws = () => {
    const x = `AKIA${Array.from({ length: 16 }, () => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[int(32)]).join("")}`;
    values.push(x);
    return x;
  };
  const hex = () => Array.from({ length: 40 }, () => "0123456789abcdef"[int(16)]).join("");
  const name = () => pick(["token", "password", "api_key", "u_secret"]);
  const join = () => pick([" + ", " || ", " ?? "]);
  const forms = [
    () => {
      const prose = pick(["Enter your password", "Wrong API key.", "Please give the passphrase", "Your access token?", "Check the client secret"]);
      return { text: `var ${name()} =\n  gs.info('${prose}')${join()}'${v()}'`, kept: [`'${prose}'`] };
    },
    () => ({ text: `var ${name()} =\n  gs.info('{"key":"${aws()}"}')${join()}'${v()}'`, kept: [`'{"key":"[REDACTED:secret]"}'`] }),
    () => {
      const property = pick(["x_acme.api.token", "x.api_key", "x_acme.client_secret", "glide.oauth.token"]);
      return pick([
        { text: `${name()} = gs.getProperty('${property}')${join()}'${v()}'`, kept: [`'${property}'`] },
        { text: `var ${name()} = gs.getProperty("${property}", "${v()}");`, kept: [`"${property}"`] },
      ]);
    },
    () => {
      const id = hex();
      const lead = pick(["deployed commit ", "Commit: ", "at commit #", "built from commit "]);
      return { text: `gs.info('${lead}${id}');\n${name()} = '${v()}';`, kept: [`'${lead}${id}'`] };
    },
  ];
  const { text, kept } = forms[int(forms.length)]();
  return { text, values, kept };
}
