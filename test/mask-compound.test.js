// FIX-145: every compound assignment is an operator after a secret-named name, and a value's chain reads on past
// `typeof`, past `new` before a call that gives its argument back, and over a ternary's condition that holds no
// secret-named operand to its branches, whose literals it masks. That reading only adds to version 10's (FIX-144): where
// a text holds such a shape, what either hides stays hidden (src/mask/text.ts additive). Offline. The generators
// (test/support/mask-corpus.mjs) are seeded.
import { test } from "node:test";
import assert from "node:assert/strict";
import { maskLine } from "../build/history.js";
import { maskShown } from "../build/history-view.js";
import { MARKER, maskLogLine, maskScript, maskText } from "../build/mask/index.js";
import { maskAsVersion10, maskAsVersion16 } from "../build/mask/text.js";
import { getterCompare, queryArguments, showing, ternaryBranches } from "./support/mask-corpus.mjs";
import { assertLinear } from "./support/timing.mjs";

const M = MARKER;
// The value's halves apart, so that no committed line looks like a credential.
const key = ["Zq7Rt", "4Mx8Q"].join("");

const READINGS = {
  "the journal's script": (text) => maskLine({ kind: "started", script: text }).script,
  "history show": (text) => maskShown(maskLine({ kind: "started", script: text })).script,
  "a condition": (text) => maskText(text),
  "an encoded query": (text) => maskText(text, "query"),
  "a log line": (text) => maskLogLine(text).value,
};

test("a literal compound-assigned to a secret-named name, given to `new String` or in a ternary's branch after a comparison is masked in the journal's script, a condition and a log line (FIX-145)", () => {
  const operators = ["+=", "-=", "*=", "/=", "%=", "**=", "<<=", ">>=", ">>>=", "&=", "|=", "^=", "&&=", "||=", "??="];
  const texts = [
    ...operators.map((operator) => `token ${operator} '${key}';`),
    `current.u_password ||= '${key}';`,
    `password -= "${key}";`,
    `api_key ??= '${key}';`,
    `gr.u_token &&= '${key}';`,
    `var token = new String('${key}');`,
    `token = x + new String("${key}");`,
    `var token = typeof x === 'undefined' ? '${key}' : x;`,
    `var token = typeof x === 'undefined' ? gs.getProperty('x.y') : '${key}';`,
    `var token = a < b ? '${key}' : c;`,
  ];
  const shown = [];
  for (const text of texts)
    for (const [reading, mask] of Object.entries(READINGS)) {
      // In an encoded query `^` ends a term, so no compound assignment is one there.
      if (reading === "an encoded query") continue;
      const masked = mask(text);
      if (masked.includes(key)) shown.push(`${reading}: ${text} => ${masked}`);
    }
  assert.deepEqual(shown, []);
  // The operator, the compared literal and the code stay; so does a compound assignment to a name that is no secret's.
  assert.equal(maskLogLine(`token += '${key}';`).value, `token += '${M}';`);
  assert.equal(maskLogLine(`var token = new String('${key}');`).value, `var token = new String('${M}');`);
  assert.equal(maskLogLine(`var token = typeof x === 'undefined' ? '${key}' : x;`).value, `var token = typeof x === '${M}' ? '${M}' : x;`);
  assert.equal(
    maskLogLine("count += 'abc'; var ok = typeof x === 'undefined' ? 'a' : new String('b');").value,
    "count += 'abc'; var ok = typeof x === 'undefined' ? 'a' : new String('b');",
  );
  // A comparison of a secret-named operand in a branch is the tokenizer's to read, as before.
  assert.equal(maskLogLine(`var token = x ? current.u_password == '${key}' : y;`).value, `var token = ${M} ? current.u_password == '${M}' : y;`);
});

test("in a secret's value, a ternary whose condition holds no secret-named operand has the literals of its branches masked, in a call, an array or an object too, whatever the condition (FIX-145, F145-1)", () => {
  // The value's halves apart, so that no committed line looks like a credential; digits, which no shape rule finds.
  const digits = ["9182", "73645"].join("");
  const texts = [
    `var password = x != null && x != '' ? x : '${digits}';`,
    `var password = (x != null && x != '') ? x : '${digits}';`,
    `var password = x != null || x != '' ? '${digits}' : x;`,
    `password = (a && b) ? '${digits}' : c;`,
    `var password = ('k' in gr.name || gs.nil(y)) ? String("${digits}") : ['a', "${digits}"];`,
    `var token = k in obj ? fn('${digits}') : z;`,
    `var token = x instanceof Y ? '${digits}' : z;`,
    `var token = x ? fn('${digits}') : z;`,
    `var token = x === 'a' ? fn('${digits}') : z;`,
    `var token = x === 'a' ? ['${digits}'] : z;`,
    `var token = x === 'a' ? { k: '${digits}' } : z;`,
    `var token = x ? { "k": "${digits}" } : null;`,
    `token = a && b ? gs.getProperty('x.y', '${digits}') : '';`,
    `current.u_password = x.length > 0 && y ? '${digits}' : '';`,
    `var secret = fn(a && b ? '${digits}' : c);`,
    `token += x + (y.length > 0 && !z ? '${digits}' : fn("${digits}"));`,
  ];
  const shown = [];
  for (const text of texts)
    for (const [reading, mask] of Object.entries(READINGS)) {
      const masked = mask(text);
      if (masked.includes(digits)) shown.push(`${reading}: ${text} => ${masked}`);
    }
  assert.deepEqual(shown, []);
  // The condition stays as the masking before read it; a branch's call keeps its code, not its arguments (a property's
  // name too); an object keeps its keys.
  assert.equal(maskScript(texts[0]).value, `var password = ${M} != null && x != '' ? x : '${M}';`);
  assert.equal(maskScript(texts[12]).value, `token = ${M} && b ? gs.getProperty('${M}', '${M}') : '';`);
  assert.equal(maskLogLine(texts[11]).value, `var token = ${M} ? { "${M}": "${M}" } : null;`);
  // A ternary whose condition names a secret was read as version 10 reads it up to version 17: the tokenizer reads the condition.
  // Since FIX-207 its branches are masked too (a test at the end of test/mask-merge.test.js).
  for (const text of ["var token = current.u_token != '' ? fn('abc') : z;", "token = current.u_api_key == 'abc' ? fn('def') : z;"])
    for (const kind of ["script", "text", "log"]) assert.equal(maskAsVersion16(text, kind), maskAsVersion10(text, kind), `${kind}: ${text}`);
});

test("what version 10 hides after a compound assignment stays hidden: a value compared with a getter, a query term in a getter's argument, a condition that does not parse (FIX-145)", () => {
  const texts = [
    ...["+=", "-=", "||=", "??=", "&&=", "|="].flatMap((operator) => [
      `token ${operator} gs.getProperty('x.api_key') == '${key}' ? a : b;`,
      `token ${operator} current.getValue('u_token') === '${key}' ? a : b;`,
      `token ${operator} gs.getProperty('x.api_key') != '${key}';`,
    ]),
    `token ??= gs.getProperty('u_token=${key}');`,
    `credential &&= gs.getProperty('u_api_key=${key}');`,
    `password += current.getValue('u_password=${key}');`,
    `apiKey+=map["NQu_tokenLIKE${key}"] in`,
  ];
  const shown = [];
  for (const text of texts)
    for (const [reading, mask] of Object.entries(READINGS)) {
      const masked = mask(text);
      if (masked.includes(key)) shown.push(`${reading}: ${text} => ${masked}`);
    }
  assert.deepEqual(shown, []);
});

test("differential against version 10: in the compound generator, the getter-compared and ternary families and FIX-144's encoded queries in an argument, no value that version 10 hides shows in any reading, and what FIX-145 adds is pinned (FIX-145)", () => {
  const corpora = [
    ["compound, all planted", queryArguments(101, false, { compound: true })],
    ["compound, targeted", queryArguments(11, true, { compound: true })],
    ["getter-compared", getterCompare(1)],
    ["ternary branches", ternaryBranches(1)],
    ["FIX-144's, all planted", queryArguments(202, false)],
  ];
  const readings = {
    "the journal's script": ["script", (text) => maskScript(text).value],
    "a condition": ["text", (text) => maskText(text)],
    "an encoded query": ["query", (text) => maskText(text, "query")],
    "a log line": ["log", (text) => maskLogLine(text).value],
  };
  const lost = [];
  const changed = [];
  const added = Object.fromEntries(Object.keys(readings).map((reading) => [reading, 0]));
  let planted = 0;
  for (const [corpus, next] of corpora)
    for (let i = 0; i < 250; i++) {
      const { text, values } = next();
      planted += values.length;
      for (const [reading, [kind, mask]] of Object.entries(readings)) {
        const before = maskAsVersion10(text, kind);
        const after = mask(text);
        const shownAfter = new Set(showing(after, values));
        for (const value of values) {
          if (!before.includes(value) && shownAfter.has(value)) lost.push(`${corpus}, ${reading}: ${text} => ${after}`);
          if (before.includes(value) && !shownAfter.has(value)) added[reading]++;
        }
        const again = kind === "script" ? maskScript(after, true).value : kind === "log" ? maskLogLine(after).value : maskText(after, kind);
        if (again !== after) changed.push(`${corpus}, ${reading}: ${text} => ${after} => ${again}`);
      }
    }
  assert.ok(planted > 2000, `${planted} values planted`);
  assert.deepEqual(lost, []);
  assert.deepEqual(changed, []);
  // What FIX-145 masks beyond version 10 (and since FIX-147 the third reading in a condition that does not parse and in a log
  // line: 523 and 483 before; since the widening to every literal argument of a call in a secret's value: 653 and 529; since FIX-148's shapes after a group and every literal read by its shape: 689 and 644; since FIX-149's literals compared in a secret's value: 769 and 718; since FIX-207's ternary branches and joined literals: 781 and 728 before; FIX-248's line catch-all masks every literal of a line that names a secret: 813 in a log line before); a change of a count is a change of the masking, to be looked at and pinned again.
  assert.deepEqual(added, { "the journal's script": 532, "a condition": 969, "an encoded query": 269, "a log line": 893 });
});

test("FIX-145's reading is linear in the text: compound assignments, typeof, new String and ternaries in a script, a condition and a log line (FIX-145)", () => {
  const unit = (i) =>
    `token += 'Zq7m${i.toString(36)}q'; var password = typeof y === 'u' ? 'Zq7n${i.toString(36)}q' : y; secret = new String('Zq7o${i.toString(36)}q') + a;\n` +
    `var pwd = (x != null && x.a && x.b && x.c && x.d && x.e) ? fn('Zq7p${i.toString(36)}q') : ['Zq7r${i.toString(36)}q']; api_key = a && b && c && d && e && f && g;\n`;
  const input = (size) => {
    let text = "";
    for (let i = 0; text.length + unit(i).length <= size; i++) text += unit(i);
    return text;
  };
  // The masking keeps the last text it parsed, so another one comes between two runs of the same.
  for (const [what, mask, sizes] of [
    ["the journal's script", (text) => maskScript(text).value, [1 << 12, 1 << 17]],
    ["a condition", (text) => maskText(text), [1 << 10, 1 << 14]],
    ["a log line", (text) => maskLogLine(text).value, [1 << 12, 1 << 17]],
  ]) {
    const masked = assertLinear((text) => (mask("x"), mask(text)), input, sizes, 10, what);
    assert.doesNotMatch(masked, /Zq7[mnopr][0-9a-z]+q/, `${what}: a value shows`);
  }
});
