// The masking stays linear in the text: the merge of the readings (FIX-144) and the shapes that FIX-147 to FIX-149 add,
// in every reading. FIX-002's scans (FIX-132) are in test/mask-linear-scans-1.test.js and test/mask-linear-scans-2.test.js,
// with FIX-144's script and condition in the second, split by their time: the runner's --test-timeout counts for a whole
// file (FIX-136), and a file should take under 80 s under coverage (FIX-246).
import { test } from "node:test";
import assert from "node:assert/strict";
import { maskLogLine, maskScript, maskText } from "../build/mask/index.js";
import { unionOf } from "../build/mask/text.js";
import { assertLinear } from "./support/timing.mjs";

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

test("a ternary's branches in a secret's value and a literal joined to a masked one are masked in time linear in the text, in every reading (FIX-207)", () => {
  const fill = (unit) => (size) => unit.repeat(Math.ceil(size / unit.length));
  const shapes = {
    "ternaries in one value": (size) => `token = ${fill("x ? 'a1b2c3' : ")(size)}z`,
    "names, each with a ternary": (size) => fill("token = a / b > 2 ? 'ab12' : 'cd34'\n")(size),
    "nested ternaries": (size) => `token = ${fill("x ? (y ? 91827 : 'a') : ")(size)}0`,
    "a long `+` chain": (size) => `token = 'u_token=' + ${fill("'a1b2' + ")(size)}'z'`,
    "long chains, each after a name": (size) => fill("token = 'x' + 'a1b2' + 'c3d4' + 'e5'\n")(size),
    "divisions in a condition": (size) => `token = ${fill("a / b ? ")(size)}c : d`,
    "regexes in a condition": (size) => `token = ${fill("/a[/]b/.test(x) ? 'q1' : ")(size)}d`,
    "slashes that open no regex": (size) => `token = x ? ${fill("/a ")(size)}`,
    "unclosed quotes after a ternary": (size) => `token = x ? ${fill("'a")(size)}`,
    "question marks only": (size) => `token = ${fill("? ")(size)}`,
    "colons only": (size) => `token = x ? ${fill(": ")(size)}`,
    "closers and openers": (size) => `token = ${fill(") ? (")(size)}`,
  };
  for (const [name, input] of Object.entries(shapes))
    for (const [what, mask, sizes] of [
      ["the journal's script", (text) => maskScript(text).value, [1 << 12, 1 << 15]],
      ["a condition", (text) => maskText(text), [1 << 10, 1 << 13]],
      ["a log line", (text) => maskLogLine(text).value, [1 << 12, 1 << 15]],
    ])
      assertLinear((text) => (mask("x"), mask(text)), input, sizes, 10, `${name} as ${what}`);
});

test("a script line that names a secret has every literal on it masked in time linear in the line, in every reading (FIX-248)", () => {
  const fill = (unit) => (size) => unit.repeat(Math.ceil(size / unit.length));
  const shapes = {
    "literals on one line": (size) => `token = ${fill("f('a1b2', \"c3d4\") + ")(size)}0`,
    "names, each with literals": (size) => fill("token = 'a' + \"b\" + 'c1d2'; x = [1, 'e3'];\n")(size),
    "unclosed quotes on a line that names a secret": (size) => `token = ${fill("'a ")(size)}`,
    "comments and quotes": (size) => `token = x ? ${fill('/* \' */ "a" : ')(size)}z`,
    "operators glued to names": (size) => fill("u_tokenCONTAINS a1b2^u_passwordSAMEAS c3d4^")(size),
    "digits after names": (size) => fill("pwd12345: a1b2 token   : c3d4 ")(size),
    "closers before a colon": (size) => `token${fill("]")(size)}: a1b2`,
    "word operators with no end": (size) => fill("u_tokenCONTAINS a1b2 u_tokenLIKE \\u0041 ")(size),
    "stray signs past 256 KB": (size) => `${"x = 1;\n".repeat(40000)}${fill("token = a b @ c1 \n")(size)}`,
  };
  for (const [name, input] of Object.entries(shapes))
    for (const [what, mask, sizes] of [
      ["the journal's script", (text) => maskScript(text).value, [1 << 12, 1 << 15]],
      ["a condition", (text) => maskText(text), [1 << 10, 1 << 13]],
      ["a log line", (text) => maskLogLine(text).value, [1 << 12, 1 << 15]],
    ])
      assertLinear((text) => (mask("x"), mask(text)), input, sizes, 10, `${name} as ${what}`);
});
