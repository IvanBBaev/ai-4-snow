// FIX-284: the values beside a secret's name that FIX-148, FIX-149, FIX-207 and FIX-248 left showing. Each form of the item is
// masked (a), is masked already by version 20 (b), or is a documented limit (c: SECURITY.md's masking limits), and each has a
// neighbour that names no secret and prints as written. Offline. Values are built from halves.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { maskLogLine, maskScript, maskText } from "../build/mask/index.js";
import { maskAsVersion20, maskAsVersion23, maskAsVersion24 } from "../build/mask/text.js";

const V = ["qzvab", "nejtknw"].join("");
const S = ["xz", "9"].join("");
const D = ["ab", "1"].join("");

const readings = {
  "the journal's script": (text) => maskScript(text).value,
  "a condition": (text) => maskText(text),
  "a log line": (text) => maskLogLine(text).value,
};
const readingsV20 = {
  "the journal's script": (text) => maskAsVersion20(text, "script"),
  "a condition": (text) => maskAsVersion20(text, "text"),
  "a log line": (text) => maskAsVersion20(text, "log"),
};
const readingsV23 = {
  "the journal's script": (text) => maskAsVersion23(text, "script"),
  "a condition": (text) => maskAsVersion23(text, "text"),
  "a log line": (text) => maskAsVersion23(text, "log"),
};
const readingsV24 = {
  "the journal's script": (text) => maskAsVersion24(text, "script"),
  "a condition": (text) => maskAsVersion24(text, "text"),
  "a log line": (text) => maskAsVersion24(text, "log"),
};
const markers = (text) => (text.match(/\[REDACTED:[a-z]+\]/g) ?? []).length;

/** Each reading hides every value of `values` in `text`. */
function hidden(text, values = [V], reads = readings) {
  for (const [name, read] of Object.entries(reads)) {
    const out = read(text);
    for (const value of values) assert.ok(!out.includes(value), `${name} shows ${value} in ${JSON.stringify(text)}: ${JSON.stringify(out)}`);
    assert.equal(maskedAgain(name, out), out, `${name} masks ${JSON.stringify(out)} again to something else`);
  }
}
const maskedAgain = (name, out) =>
  name === "the journal's script" ? maskScript(out, true).value : name === "a condition" ? maskText(out) : maskLogLine(out).value;

/** Each reading prints `text` as written. */
function printed(text) {
  for (const [name, read] of Object.entries(readings)) assert.equal(read(text), text, `${name} changes ${JSON.stringify(text)}`);
}

/** Each reading gives what version 23 gave (a text that FIX-295's rules leave alone). */
function sameAsV23(text) {
  for (const [name, read] of Object.entries(readings))
    assert.equal(read(text), readingsV23[name](text), `${name} reads ${JSON.stringify(text)} otherwise than version 23`);
}

/** Each reading gives what version 24 gave (a text that FIX-307's rules leave alone). */
function sameAsV24(text) {
  for (const [name, read] of Object.entries(readings))
    assert.equal(read(text), readingsV24[name](text), `${name} reads ${JSON.stringify(text)} otherwise than version 24`);
}

/** The readings of `text` (by default those of now) that show `value`. */
const showing = (text, value = V, reads = readings) =>
  Object.entries(reads)
    .filter(([, read]) => read(text).includes(value))
    .map(([name]) => name);

test("(a) a ternary's branch that starts its line and is followed by `:` is masked, an object's key still stays (form 1)", () => {
  hidden(`var x = cond ?\n "${V}" : fn(password);`);
  hidden(`var x = cond ?\n a :\n  "${V}" : fn(password);`);
  hidden(`var x = cond ?\n\n   "${V}" : fn(1, password);`);
  // The neighbours: keys at the start of a line, after `{` and after `,`, read as version 20 reads them.
  for (const text of [`var o = {\n  "rows": 1,\n  "token": p\n};`, `{"a": 1,\n"rows": 2, "token": p}`]) {
    for (const [name, read] of Object.entries(readings))
      assert.equal(read(text), readingsV20[name](text), `${name} reads ${JSON.stringify(text)} otherwise than version 20`);
  }
  printed(`var x = cond ?\n "ok" : fn(1);`);
});

test("(a) a contraction's apostrophe in an earlier literal does not leave a value of the line showing (form 3)", () => {
  hidden(`password = 'don't' + '${V}'`);
  hidden(`var password = "x"; var t = 'it's'; foo('${V}')`);
  hidden(`var o = { pass: 'it's', password: '${V}' }`);
  printed(`if (x == 'it's') y = 'ok'`);
  printed(`var msg = 'it's ok'; log('${V}')`);
});

test("(a) a literal compared with `<` or `>` in a secret's value that goes on over lines is masked (form 7, FIX-149)", () => {
  hidden(`var password = ok &&\n  limit < '${V}';`);
  hidden(`var password = ok ||\n  limit >= '${V}';`);
  hidden(`var password = (a +\n  b > '${V}') ? 1 : 2;`);
  printed(`if (a &&\n limit < 'abc') {}`);
  printed(`var count = ok &&\n  limit < 'abc';`);
});

test("(a) a bare value of one to three characters after a group in a secret's value is masked, a name that is no secret's prints (form 7, FIX-148)", () => {
  for (const text of [`token = f(a) + ${S}`, `u_token=(a)${S}`, `secret = g('x') || ${D}`]) {
    for (const [name, read] of Object.entries(readings)) {
      const out = read(text);
      assert.ok(!out.includes(S) && !out.includes(D), `${name} shows a short value in ${JSON.stringify(text)}: ${JSON.stringify(out)}`);
    }
  }
  printed(`count = f(a) + ${S}`);
  printed(`total = (a) + ${D}`);
  printed(`var tokens = f(a) + i;`.replace("tokens", "items"));
});

test("(b) FIX-149's comparisons with `<`, `>` and in a `case`, and FIX-207's comment, template and `+`-joined branches are masked by version 20 and now", () => {
  const texts = [
    `token = x < '${V}'`,
    `current.u_token > '${V}'`,
    `if (password < '${V}') {}`,
    `switch (current.u_token) { case '${V}': return 1; }`,
    `var password = (function(){\n switch (a) {\n case '${V}': return 1;\n }\n })();`,
    `password = x ? 1 : /* '${V}' */ 2`,
    `password = x ?\n /* '${V}' */ 1 : 2`,
    `password = x ? a : b // '${V}'`,
    "password = x ? `${a} " + V + "` : 2",
    "password = x ?\n `a ${b} " + V + " c` : 2",
    `password = 'abc' + '${V}' + '${V}x'`,
    `password = x ?\n 'abc' + '${V}' :\n 2`,
  ];
  for (const text of texts) {
    hidden(text, [V], readingsV20);
    hidden(text);
  }
});

test("a braced object under a secret's name is masked whole, its keys too (FIX-283; a limit of FIX-284)", () => {
  for (const text of [`password = {"${V}": 1}`, `/* } */ password = {"${V}": 1}`]) hidden(text);
});

test("(c) the forms that stay as limits show as measured, each beside the neighbour a rule would mask (SECURITY.md)", () => {
  const all = ["the journal's script", "a condition", "a log line"];
  const text = ["a condition", "a log line"];
  const limits = [
    // Form 4: a line comment with a quote, the value on the next line; the neighbour is a call after a secret's line.
    [`var password = 'x' // '\nfoo('${V}')`, V, all, `foo('ok')`, all],
    // Form 6: a value on a line whose only secret word is inside a value literal; the neighbour is a message.
    [`var x = 'my password is'; y = '${V}'`, V, all, `var msg = 'enter your password'; label = 'Name'`, all],
    // A doubly garbled condition (a full merge masked `)` and `^active=true`): a lower-case value no reading pairs; the neighbour is a sentence.
    [`password is ${V}`, V, text, `the password is required`, text],
    // A value on a line that names no secret, masked by its shape only; the neighbour is an ordinary assignment.
    [`var y = '${V}'`, V, all, `var y = 'ok'`, all],
    // A single-digit number in a ternary's branch (an index or a flag).
    [`var password = ok ? 7 : 3`, "7", all, `var count = ok ? 7 : 3`, all],
    // The prefix of a random run that starts with a field and an operator word; the neighbour is an encoded query.
    [`x = 'abcINxK7q2mZp9Rw4tY8uB3nL'`, "abcIN", all, `q = 'stateINnew,open'`, all],
    // FIX-295: an object after `:` in a ternary's branch on one line is an object member's value as well; the neighbour is a nested object.
    [`password = a ? 1 : {'${V}': 1}`, V, all, `var o = {"a": {"rows": 1}}`, all],
  ];
  for (const [limit, value, shown, neighbour, names] of limits) {
    assert.deepEqual(showing(limit, value), shown, `where ${JSON.stringify(limit)} shows ${value}`);
    for (const name of names) assert.equal(readings[name](neighbour), neighbour, `${name} changes the neighbour ${JSON.stringify(neighbour)}`);
  }
});

test("a script past 256 KB keeps a value after two words with no stray sign, as a limit (form 5)", () => {
  const pad = "var a = 1;\n".repeat(25000);
  const text = `${pad}password foo bar ${V}\n${pad}`;
  assert.ok(text.length > 262144);
  assert.ok(maskScript(text).value.includes(V));
  assert.ok(!maskScript(text.replace("password foo bar", "password = 'x' @")).value.includes("= 'x'"));
});

test("masking twice changes nothing on the forms of this item", () => {
  const texts = [
    `var x = cond ?\n "${V}" : fn(password);`,
    `password = 'don't' + '${V}'`,
    `var password = ok &&\n  limit < '${V}';`,
    `token = f(a) + ${S}`,
    `u_token=(a)${S}`,
    `var password = 'x' // '\nfoo('${V}')`,
  ];
  for (const text of texts) {
    const once = [maskScript(text), maskText(text), maskLogLine(text)].map((m) => (typeof m === "string" ? m : m.value));
    assert.equal(maskScript(once[0], true).value, once[0]);
    assert.equal(maskText(once[1]), once[1]);
    assert.equal(maskLogLine(once[2]).value, once[2]);
  }
});

test("over-masking on ordinary lines stays under FIX-248's 2 % line (FIX-284's readings add to version 20's)", () => {
  const lines = new Set();
  for (const dir of ["src/mask", "src/analyzer"]) {
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
      for (const line of readFileSync(`${dir}/${file}`, "utf8").split("\n")) if (/[a-zA-Z]/.test(line)) lines.add(line.slice(0, 2000));
    }
  }
  let more = 0;
  for (const line of lines) {
    for (const kind of ["script", "text", "log"]) {
      const now = kind === "script" ? maskScript(line).value : kind === "text" ? maskText(line) : maskLogLine(line).value;
      if (markers(now) > markers(maskAsVersion20(line, kind))) {
        more++;
        break;
      }
    }
  }
  assert.ok(more / lines.size < 0.02, `${more} of ${lines.size} lines masked more`);
});

// FIX-295: the four forms that FIX-284 left as limits, each masked by a narrow rule inside a secret's value (masking version 24).
test("(FIX-295, form 1) a literal in a `//` comment on its own line after a line that ends in `?` or `:` in a secret's value is masked", () => {
  hidden(`password = x ?\n // '${V}'\n 2 : 3`);
  hidden(`password = x ? 1 :\n // '${V}'\n 2`);
  hidden(`password = x ?\n // a\n // "${V}"\n 2 : 3`);
  hidden(`var p = a ? b : c;\n token = x ?\r\n  // '${V}'\r\n 2 : 3`);
  // The neighbours: a comment with no quote, a comment in a ternary under a name that is no secret's, a comment after a line that does not end in `?` or `:`.
  sameAsV23(`password = x ?\n // pick one\n 2 : 3`);
  printed(`var y = x ?\n // 'abc'\n 2 : 3`);
  sameAsV23(`var password = 1;\n// 'abc'\nfoo();`);
  assert.deepEqual(showing(`password = x ?\n // '${V}'\n 2 : 3`, V, readingsV23), ["the journal's script", "a condition", "a log line"]);
  assert.deepEqual(showing(`password = x ?\n // '${V}'\n 2 : 3`), []);
});

test("(FIX-295, form 2) a literal on the line that starts with `/` after a secret's line that leaves a quote open is masked", () => {
  hidden(`password = x ? 'a\n/ '${V}' : 'z'`);
  hidden(`if (password == x ? 'a\n/ '${V}' : 'z') {}`);
  hidden(`password = x ? 'a\n  / '${V}'`);
  // The neighbours: a division in a ternary under a name that is no secret's, a line that starts with `/` after a line whose quotes close, a comment line.
  printed(`var r = x ? 6 / 3 : 'z'`);
  printed(`var r = x ? 'a\n/ 'abc' : 'z'`);
  sameAsV23(`password = 'x';\n/ 'abc'`);
  assert.deepEqual(showing(`password = x ? 'a\n/ '${V}' : 'z'`, V, readingsV23), ["a condition", "a log line"]);
});

test("(FIX-295, form 3) the keys of a `{` that starts the line after a line of a secret's value that ends in `?` or `:` are masked", () => {
  hidden(`password = a ?\n {'${V}': 1} : 2`);
  hidden(`password = a ? 1 :\n {'${V}': 1}`);
  hidden(`password = a ?\n {\n 'k': 1,\n '${V}': 2\n } : 2`);
  // The neighbours: the same under a name that is no secret's, keys after `{` and `,` that no branch opens.
  printed(`count = a ?\n {'rows': 1} : 2`);
  for (const text of [`var o = {\n  "rows": 1,\n  "token": p\n};`, `password = {\n "a": 1,\n "rows": 2 }`]) {
    for (const [name, read] of Object.entries(readings))
      assert.equal(read(text), readingsV23[name](text), `${name} reads ${JSON.stringify(text)} otherwise than version 23`);
  }
  assert.ok(!maskScript(`password = a ?\n {'rows': 1} : 2`).value.includes("rows"));
});

test("(FIX-295, form 4) a bare value of one to three characters after a line that starts with an operator and follows a group is masked", () => {
  for (const text of [`token = f(a)\n+ ${S}`, `token = f(a)\n  || ${D}`, `u_token=(a)\n\n??${S}`, `secret = g('x')\n+ '${V}'`]) {
    for (const [name, read] of Object.entries(readings)) {
      const out = read(text);
      assert.ok(![S, D, V].some((v) => out.includes(v)), `${name} shows a value in ${JSON.stringify(text)}: ${JSON.stringify(out)}`);
      assert.equal(maskedAgain(name, out), out);
    }
  }
  // The neighbours: the same lines under a name that is no secret's, and a line after a group that starts with no operator.
  printed(`count = f(a)\n+ ${S}`);
  printed(`total = (a)\n|| ${D}`);
  printed(`var tokens = f(a)\n${S};`.replace("tokens", "items"));
  assert.ok(maskScript(`token = f(a)\n${S}`).value.includes(S));
});

test("masking twice changes nothing on the forms of FIX-295", () => {
  const texts = [
    `password = x ?\n // '${V}'\n 2 : 3`,
    `password = x ? 'a\n/ '${V}' : 'z'`,
    `password = a ?\n {\n 'k': 1,\n '${V}': 2\n } : 2`,
    `token = f(a)\n+ ${S}`,
  ];
  for (const text of texts) {
    const once = [maskScript(text), maskText(text), maskLogLine(text)].map((m) => (typeof m === "string" ? m : m.value));
    assert.equal(maskScript(once[0], true).value, once[0]);
    assert.equal(maskText(once[1]), once[1]);
    assert.equal(maskLogLine(once[2]).value, once[2]);
  }
});

test("over-masking on ordinary lines and on three lines together stays under 2 % against version 23 (FIX-295)", () => {
  const units = new Set();
  for (const dir of ["src/mask", "src/analyzer"]) {
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
      const lines = readFileSync(`${dir}/${file}`, "utf8").split("\n");
      for (let i = 0; i < lines.length; i++) {
        if (/[a-zA-Z]/.test(lines[i]))
          units.add(
            lines
              .slice(i, i + 3)
              .join("\n")
              .slice(0, 3000),
          );
      }
    }
  }
  let more = 0;
  for (const unit of units) {
    for (const kind of ["script", "text", "log"]) {
      const now = kind === "script" ? maskScript(unit).value : kind === "text" ? maskText(unit) : maskLogLine(unit).value;
      if (markers(now) > markers(maskAsVersion23(unit, kind))) {
        more++;
        break;
      }
    }
  }
  assert.ok(more / units.size < 0.02, `${more} of ${units.size} texts masked more`);
});

// FIX-307: the four forms that FIX-295 left as limits (SECURITY.md rows 9 to 12), each a narrow rule (masking version 25).
test("(FIX-307, form 9) the keys of a `{` on a line after a line of a secret's value that does not end in `?` or `:` are masked", () => {
  hidden(`password = a\n{'${V}': 1}`);
  hidden(`password = a\n{\n 'k': 1,\n '${V}': 2\n}`);
  printed(`count = a\n{'rows': 1}`);
  sameAsV24(`password = a;\n{'rows': 1}`);
  assert.deepEqual(showing(`password = a\n{'${V}': 1}`, V, readingsV24), ["a condition", "a log line"]);
});

test("(FIX-307, form 10) a literal in a `//` comment after a code line that follows a `?` or `:` line in a secret's value is masked", () => {
  hidden(`password = x ?\nfoo();\n// '${V}'`);
  hidden(`password = x ?\n\nfoo();\n// "${V}"`);
  printed(`var y = x ?\nfoo();\n// 'abc'`);
  sameAsV24(`var password = 1;\nfoo();\n// 'abc'`);
  assert.deepEqual(showing(`password = x ?\nfoo();\n// '${V}'`, V, readingsV24), ["a condition", "a log line"]);
});

test("(FIX-307, form 11) a literal on a line that starts with `/` two or more lines after a line that leaves a quote open is masked", () => {
  hidden(`password = x ? 'a\nb\n/ '${V}' : 'z'`);
  printed(`var r = x ? 6 / 3 : 'z'`);
  sameAsV24(`password = 'x';\nb\n/ 'abc'`);
  assert.deepEqual(showing(`password = x ? 'a\nb\n/ '${V}' : 'z'`, V, readingsV24), ["a condition", "a log line"]);
});

test("(FIX-307, form 12) a bare value of one to three characters before a line that starts with an operator, after a plain value, is masked", () => {
  for (const text of [`token = a\n+ ${S}`, `token = a\n  || ${D}`, `u_token = a\n??${S}`]) hidden(text, [S, D]);
  printed(`total = a\n+ n`);
  printed(`count = a\n|| ${D}`);
  assert.ok(maskScript(`token = a\n${S}`).value.includes(S));
});

test("masking twice changes nothing on the forms of FIX-307", () => {
  for (const text of [`password = a\n{'${V}': 1}`, `password = x ?\nfoo();\n// '${V}'`, `password = x ? 'a\nb\n/ '${V}' : 'z'`, `token = a\n+ ${S}`]) {
    const once = [maskScript(text), maskText(text), maskLogLine(text)].map((m) => (typeof m === "string" ? m : m.value));
    assert.equal(maskScript(once[0], true).value, once[0]);
    assert.equal(maskText(once[1]), once[1]);
    assert.equal(maskLogLine(once[2]).value, once[2]);
  }
});

test("over-masking on ordinary lines and on three lines together stays under 2 % against version 24 (FIX-307)", () => {
  const units = new Set();
  for (const dir of ["src/mask", "src/analyzer"]) {
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
      const lines = readFileSync(`${dir}/${file}`, "utf8").split("\n");
      for (let i = 0; i < lines.length; i++)
        if (/[a-zA-Z]/.test(lines[i]))
          units.add(
            lines
              .slice(i, i + 3)
              .join("\n")
              .slice(0, 3000),
          );
    }
  }
  let more = 0;
  for (const unit of units) {
    for (const kind of ["script", "text", "log"]) {
      const now = kind === "script" ? maskScript(unit).value : kind === "text" ? maskText(unit) : maskLogLine(unit).value;
      if (markers(now) > markers(maskAsVersion24(unit, kind))) {
        more++;
        break;
      }
    }
  }
  assert.ok(more / units.size < 0.02, `${more} of ${units.size} texts masked more`);
});
