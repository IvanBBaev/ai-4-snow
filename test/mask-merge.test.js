// FIX-144: a journal script that names a secret, and a condition whose reading as code leaves code that parses and
// names a secret, is read as code, as a log line and, where it holds a literal that starts as an encoded query's term,
// as code that masks one in a call's argument; what any reading hides stays hidden (src/mask/text.ts mergeReadings).
// Offline. The generators (test/support/mask-corpus.mjs) are seeded: one seed always draws the same texts. Split by their
// time (FIX-246: a file should take under 80 s under coverage, far from the 180 s that Node 22's --test-timeout gives a
// whole file), FIX-144's own tests are in test/mask-merge-readings.test.js and the scans over generated texts of FIX-148
// and FIX-149 in test/mask-merge-groups.test.js and test/mask-merge-comparisons.test.js; the property that the merge hides
// what each reading hides is in test/mask-merge-union.test.js, and the readings they share in test/support/mask-merge.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { maskLine } from "../build/history.js";
import { maskShown } from "../build/history-view.js";
import { MARKER, maskLogLine, maskScript, maskText } from "../build/mask/index.js";
import { maskAsVersion12, maskAsVersion13, maskAsVersion14, maskAsVersion15, maskAsVersion16 } from "../build/mask/text.js";
import { gluedPieces, queryArguments } from "./support/mask-corpus.mjs";
import { readNow, readV14, readV15, readV16 } from "./support/mask-merge.mjs";

const M = MARKER;

const LOG_NAMES = "(?:password|passwd|pwd|passphrase|secret|token|api_?key|apiKey|private_key|client_secret|access_token)";
const LOG_CLASS = new RegExp(`${LOG_NAMES}\\s*(?:===?|:=|=|:)\\s*(?:<o>)?[\\w$.]*\\(\\s*(['"])(?:${LOG_NAMES}\\s*[:=]\\s*|\\{"${LOG_NAMES}":")<V>`, "i");

test("a log line's text in the first argument of a call that is a secret's value hides its value in the journal's script, written and read back, and in a condition (FIX-146)", () => {
  // The value's halves apart, so that no committed line looks like a credential.
  const value = ["Zq7Gh", "2Kx9W"].join("");
  const texts = [
    `token = gs.info('pwd: ${value}')`,
    `u_token=gs.info('{"u_token":"${value}"}')`,
    `token=gs.info("password=${value}")`,
    `var secret = x.y('{"api_key":"${value}"}');`,
  ];
  for (const text of texts) {
    const written = maskLine({ kind: "started", script: text });
    const fields = {
      "written to the journal": written.script,
      "masked again on read": maskScript(text, true).value,
      "history show": maskShown({ kind: "started", script: text, scriptMasked: true, maskVersion: 12 }).script,
      "a condition": maskText(text),
    };
    for (const [field, masked] of Object.entries(fields)) assert.ok(!masked.includes(value), `${field}: ${masked}`);
    assert.equal(maskLine(written).script, written.script, text);
    assert.equal(maskText(fields["a condition"]), fields["a condition"], text);
  }
  assert.equal(maskScript(texts[0]).value, `token = gs.info('${M}')`);
});

test("the log-style family shows none of this class, and nothing that version 12 hides shows now (FIX-146)", () => {
  const shown = { "version 12": 0, "version 13": 0 };
  let lost = 0;
  let planted = 0;
  for (const seed of [11, 12, 13, 14, 15, 16]) {
    const next = gluedPieces(seed, "gluedlog");
    for (let i = 0; i < 600; i++) {
      const { text, values } = next();
      planted += values.length;
      for (const kind of ["script", "text", "log"]) {
        const now = kind === "script" ? maskScript(text).value : kind === "text" ? maskText(text) : maskLogLine(text).value;
        const before = maskAsVersion12(text, kind);
        for (const value of values) {
          if (now.includes(value) && !before.includes(value)) lost++;
          if (kind !== "script") continue;
          const shape = values.reduce((part, other) => part.split(other).join(other === value ? "<V>" : "<o>"), text);
          if (!LOG_CLASS.test(shape)) continue;
          if (before.includes(value)) shown["version 12"]++;
          if (now.includes(value)) shown["version 13"]++;
        }
        // Masked twice, nothing changes.
        assert.equal(kind === "script" ? maskScript(now, true).value : kind === "text" ? maskText(now) : maskLogLine(now).value, now, text);
      }
    }
  }
  assert.ok(planted > 5000, `${planted} values planted`);
  assert.equal(lost, 0);
  assert.ok(shown["version 12"] > 0, "the class shows in version 12");
  assert.equal(shown["version 13"], 0);
});

/** A literal that an argument of a call became whole: after the call's `(` or a `,`, a literal that is a marker, and `,` or `)`. */
const WHOLE_LITERAL = /[(,]\s*(['"`])\[REDACTED:secret\]\1\s*[,)]/g;
const wholeLiterals = (masked) => (masked.match(WHOLE_LITERAL) ?? []).length;

const readThen = {
  "the journal's script": (text) => maskAsVersion13(text, "script"),
  "a condition": (text) => maskAsVersion13(text, "text"),
  "a log line": (text) => maskAsVersion13(text, "log"),
};

test("a term of an encoded query in the first argument of a call that is a secret's value is masked in a log line and in a condition that does not parse (FIX-147)", () => {
  // The values' halves apart, so that no committed line looks like a credential.
  const digits = ["9182", "73645"].join("");
  const lower = ["qzvtr", "kbnwm"].join("");
  const texts = [
    [`token = gr.addEncodedQuery('u_password>=${lower}^NQactive=true'));`, lower, ["a condition"]],
    [`var password: x.y.z(\`sys_idLIKEabc^u_api_key!=${lower}\`).trim();`, lower, ["a condition"]],
    [`if (u_token==x + gr.addEncodedQuery('ORu_passwordNOT IN${digits}^ORactive=1');`, digits, ["a condition", "a log line"]],
  ];
  for (const [text, value, showedBefore] of texts) {
    for (const reading of Object.keys(readNow)) {
      assert.ok(!readNow[reading](text).includes(value), `${reading}: ${readNow[reading](text)}`);
      const again = reading === "the journal's script" ? maskScript(readNow[reading](text), true).value : readNow[reading](readNow[reading](text));
      assert.equal(again, readNow[reading](text), `${reading} twice`);
    }
    for (const reading of showedBefore) assert.ok(readThen[reading](text).includes(value), `${reading} showed it in version 13`);
  }
});

test("a first-argument literal in a secret's value whose log line's text no start places is masked whole in every reading (FIX-147)", () => {
  const value = ["Zq7Gh", "2Kx9W"].join("");
  const digits = ["9182", "73645"].join("");
  const long = "a".repeat(70);
  const texts = [
    [`token = gs.info('login failed, pwd: ${value}')`, value],
    [`token = gs.info('the password is ${digits}')`, digits],
    [`token = gs.info('[{"token":"${digits}"}]')`, digits],
    [`token = gs.info('${long}=${digits}')`, digits],
    [`u_token ??= gs.warn("the secret is ${digits}")`, digits],
  ];
  for (const [text, secret] of texts) {
    const whole = text.replace(/\(\s*(['"`]).*\1/, (call) => `(${call.slice(1).startsWith("'") ? "'" : '"'}${M}${call[call.length - 1]}`);
    for (const [reading, mask] of Object.entries(readNow)) {
      const masked = mask(text);
      assert.ok(!masked.includes(secret), `${reading}: ${masked}`);
      assert.equal(masked, whole, reading);
      assert.equal(reading === "the journal's script" ? maskScript(masked, true).value : mask(masked), masked, `${reading} twice`);
    }
    assert.equal(maskLine({ kind: "started", script: text }).script, whole);
    assert.ok(maskShown({ kind: "started", script: text, scriptMasked: true, maskVersion: 13 }).script.includes(secret) === false);
  }
  // A text that names no secret and sits in no secret's value stays; a getter's key in a secret's value is hidden too.
  for (const mask of Object.values(readNow)) assert.equal(mask(`log = gs.info('the weather is fine')`), `log = gs.info('the weather is fine')`);
  // A line that names a secret has every literal on it masked whole (FIX-248): the name inside the literal goes with its value.
  for (const mask of Object.values(readNow)) assert.equal(mask(`gs.info('pwd: ${M}')`), `gs.info('${M}')`);
});

test("every literal argument of a call in a secret's value that no reading places is masked whole, in any position and every reading (FIX-147)", () => {
  const digits = ["9182", "73645"].join("");
  const texts = [[`token = fn(a, '${digits}')`], [`token = gr.get('u_x', '${digits}')`], [`token = gr.addQuery('u_x', '=', '${digits}')`]];
  for (const [text] of texts) {
    for (const [reading, mask] of Object.entries(readNow)) {
      const masked = mask(text);
      assert.ok(!masked.includes(digits), `${reading}: ${masked}`);
      assert.ok(!/u_x|api_key/.test(masked), `${reading}: ${masked}`);
      assert.equal(reading === "the journal's script" ? maskScript(masked, true).value : mask(masked), masked, `${reading} twice`);
    }
  }
  // A getter's key with a property name's shape stays since FIX-241 (FIX-147 masked it whole).
  for (const mask of Object.values(readNow)) assert.equal(mask(`token = gs.getProperty('x.api_key')`), `token = gs.getProperty('x.api_key')`);
});

test("the three readings differ from version 13 only by hiding more, and the literals made whole are counted (FIX-147; read as version 14, which FIX-148 only adds to)", () => {
  const counts = { lost: 0, whole: Object.fromEntries(Object.keys(readNow).map((reading) => [reading, 0])), texts: 0 };
  const families = [
    ...[11, 12, 13].flatMap((seed) => ["gluedfrag", "glued14"].map((family) => gluedPieces(seed, family))),
    ...[11, 12, 13, 14, 15, 16].map((seed) => gluedPieces(seed, "gluedlog")),
    ...[101, 202, 303].map((seed) => queryArguments(seed, false)),
  ];
  const wholeIn = Object.fromEntries(
    ["FIX-002's families", "the query family"].map((family) => [family, Object.fromEntries(Object.keys(readNow).map((r) => [r, 0]))]),
  );
  let heaviest = { made: 0, text: "" };
  families.forEach((next, n) => {
    for (let i = 0; i < 300; i++) {
      const { text, values } = next();
      counts.texts++;
      for (const reading of Object.keys(readNow)) {
        const now = readV14[reading](text);
        const before = readThen[reading](text);
        for (const value of values) if (now.includes(value) && !before.includes(value)) counts.lost++;
        const made = Math.max(0, wholeLiterals(now) - wholeLiterals(before));
        counts.whole[reading] += made;
        wholeIn[n < 9 ? "FIX-002's families" : "the query family"][reading] += made;
        if (made > heaviest.made) heaviest = { made, text: text.slice(0, 300) };
        // The journal's script masked again is read as a masked one (maskScript's `masked`), which version 14's export cannot.
        if (reading !== "the journal's script") assert.equal(readV14[reading](now), now, `${reading} twice: ${text}`);
      }
    }
  });
  assert.equal(counts.texts, 4500);
  assert.equal(counts.lost, 0);
  // Every literal of a call in a secret's value that no reading places is whole now; these families put calls there on purpose (FIX-002's: 3,600 texts, the query family's: 900).
  assert.deepEqual(wholeIn, {
    "FIX-002's families": { "the journal's script": 7, "a condition": 45, "a log line": 50 },
    "the query family": { "the journal's script": 15, "a condition": 22, "a log line": 122 },
  });
  assert.equal(heaviest.made, 2);
  assert.deepEqual(counts.whole, { "the journal's script": 22, "a condition": 67, "a log line": 172 });
});

const AFTER_KINDS = {
  digits: ["9182", "73645"].join(""),
  "lower-case letters": ["qzvtr", "kbnwm"].join(""),
  mixed: ["Zq7Gh", "2Kx9w"].join(""),
};
const STAND = { "the journal's script": 0, "history show": 1, "a condition": 2, "a condition that does not parse": 3, "a log line": 4 };

/** The text read as each place prints it: the journal's script (written, read back by `history show`), a condition, a log line. */
const printed = (text, place) =>
  [
    () => maskLine({ kind: "started", script: text }).script,
    () => maskShown({ kind: "started", script: text, scriptMasked: true, maskVersion: 14 }).script,
    () => maskText(text),
    () => maskText(text),
    () => maskLogLine(text).value,
  ][STAND[place]]();

test("a secret's value after a group or a call with a query in its argument is masked in every place that prints it, for digits, lower-case letters and mixed values (FIX-148)", () => {
  for (const [kind, v] of Object.entries(AFTER_KINDS)) {
    const parses = [`pwd=abc("activeNOT^NQu_tokenSTARTSWITH${v}"); token=("^")+'${v}'`, `token = ("a") + '${v}'`, `token = (x) + ${v}`];
    const notParsing = [`sessionToken = abc('activeNOTu_api_key>x')${v}`, `sessionToken = abc('activeNOTu_api_key>x')'${v}'`, `token = ("a")${v}`];
    for (const place of Object.keys(STAND)) {
      for (const text of place === "a condition that does not parse" ? notParsing : [...parses, ...notParsing]) {
        const masked = printed(text, place);
        assert.ok(!masked.includes(v), `${kind}, ${place}: ${masked}`);
        assert.equal(printed(masked, place), masked, `${kind}, ${place} twice: ${text}`);
      }
    }
    // What version 14 shows of the shapes, in the places that read them (a call's value after a group, a bare value after one).
    // A mixed value is masked by its shape in a log line already.
    if (kind === "mixed") continue;
    assert.ok(maskAsVersion14(`token = (x) + ${v}`, "log").includes(v), `${kind}: version 14 showed it`);
    assert.ok(maskAsVersion14(`sessionToken = abc('activeNOTu_api_key>x')${v}`, "log").includes(v), `${kind}: version 14 showed it`);
  }
  // A long plain-word literal after a group is masked whole: its length does not matter.
  const long = "hello world ".repeat(150);
  for (const place of Object.keys(STAND)) {
    const masked = printed(`token = (x) + '${long}'`, place);
    assert.ok(!masked.includes("hello world hello"), `${place}: a long literal shows`);
  }
  // A group that holds no secret's value, and names that are no secret's, stay as they are.
  for (const text of [`var x = (a + 1) + 'hello world'`, `name = abc('u_x>1')value`, `gs.info('Processed 5 records'); count = (n) + 1`]) {
    for (const place of Object.keys(STAND)) assert.equal(printed(text, place), text, `${place}: ${text}`);
  }
});

test("a literal compared with any operand in a secret's value is masked in every place that prints it, after `=` and every compound assignment (FIX-149)", () => {
  for (const [kind, v] of Object.entries(AFTER_KINDS)) {
    const parses = [
      `var token = gs.getProperty('x.api_key') == '${v}' ? a : b`,
      `token = current.getValue('u_token') === "${v}"`,
      `var pwd = x != '${v}' ? 1 : 2; gs.info('done')`,
      `sessionToken = '${v}' !== current.getValue('u_token');`,
    ];
    const notParsing = [
      `token = gs.getProperty('x.api_key') == '${v}' ? (a`,
      `password ||= x === '${v}' &&`,
      `apiKey = current.getValue('u_token') !== '${v}'] ? {`,
    ];
    const compound = ["+=", "-=", "*=", "/=", "%=", "||=", "&&=", "??=", "<<=", ">>=", ">>>=", "**=", "|=", "&=", "^="].map(
      (operator) => `token ${operator} current.getValue('u_token') == '${v}' ? a : b`,
    );
    for (const place of Object.keys(STAND)) {
      for (const text of place === "a condition that does not parse" ? notParsing : [...parses, ...notParsing, ...compound]) {
        const masked = printed(text, place);
        assert.ok(!masked.includes(v), `${kind}, ${place}: ${masked}`);
        assert.equal(printed(masked, place), masked, `${kind}, ${place} twice: ${text}`);
      }
    }
    const shapeShown = [...parses, ...compound].some((text) => ["script", "log", "text"].some((reading) => maskAsVersion15(text, reading).includes(v)));
    assert.ok(shapeShown, `${kind}: version 15 showed it`);
  }
  // A comparison outside a secret's value, a literal that says nothing, and a statement after the value stay as they are.
  for (const text of [`if (state == 'closed') x = 1`, `token = a == '' ? 1 : 2`, `var count = n == 'hello'\nif (status != 'ready') go()`]) {
    for (const reading of Object.keys(readNow)) assert.equal(readNow[reading](text), readV15[reading](text), `${reading}: ${text}`);
  }
  for (const text of [`if (state == 'closed') x = 1`, `var count = n == 'hello'\nif (status != 'ready') go()`])
    for (const place of Object.keys(STAND)) assert.equal(printed(text, place), text, `${place}: ${text}`);
});

test("a ternary's branches in a secret's value are read whatever the condition, a number in one is masked, and a literal joined to a masked one is masked whole (FIX-207)", () => {
  for (const [kind, v] of Object.entries(AFTER_KINDS)) {
    const parses = [
      `var token = current.u_token != '' ? '${v}' : z`,
      `var token = x ? 'hello there' : fn('${v}')`,
      `var apiKey = a / b > 2 ? '${v}' : 'hello there'`,
      `var apiKey = /ab+c/.test(x) ? '${v}' : 'other'`,
      `var apiKey = a / b > c / d ? '${v}' : 'q'`,
      `var token = x ? a : "${v}"`,
      `password = (x) ? "hello there" : '${v}'`,
      `token = 'https://x?token=' + '${v}' + 'hello there'`,
      `javascript:"u_token=" + "${v}" + "hello there"`,
      `var password = n.length > 1 ? (y ? '${v}' : 'z') : 'w'`,
    ];
    const notParsing = [`token = a / b ? '${v}' : (z`, `token = /ab+c/.test(x) ? '${v}' : 'other'] {`, `apiKey = x ? y + '${v}' + 'hello there' : [`];
    for (const place of Object.keys(STAND)) {
      for (const text of place === "a condition that does not parse" ? notParsing : [...parses, ...notParsing]) {
        const masked = printed(text, place);
        assert.ok(!masked.includes(v), `${kind}, ${place}: ${masked}`);
        assert.ok(!masked.includes("hello there"), `${kind}, ${place}: a branch shows: ${masked}`);
        assert.equal(printed(masked, place), masked, `${kind}, ${place} twice: ${text}`);
      }
    }
  }
  // A number in a branch: the digits a branch holds are masked, a single digit is not.
  for (const place of Object.keys(STAND)) {
    for (const text of [`var token = x ? 918273 : 0`, `var token = current.u_token ? 0 : 918273`, `var token = a / b ? 4821 : 1`]) {
      const masked = printed(text, place);
      assert.ok(!/\d{3}/.test(masked), `${place}: ${masked}`);
    }
    assert.ok(printed(`var token = current.u_token ? 1 : 2`, place).includes("1 : 2"), place);
  }
  assert.ok(maskAsVersion16(`var token = x ? 918273 : 0`, "script").includes("918273"), "version 17 showed it");
  assert.ok(maskAsVersion16(`var token = a / b > 2 ? 'hello there' : 'Zq7Gh2Kx9w'`, "log").includes("hello there"), "version 17 showed it");
  assert.ok(maskAsVersion16(`javascript:"u_token=" + "Zq7Gh2Kx9w" + "^active=true"`, "text").includes("^active=true"), "version 17 showed it");
  // Ternaries and joined literals outside a secret's value, and names that are no secret's, stay as they are.
  for (const text of [
    `var count = x ? 918273 : 0`,
    `var label = ready ? 'hello there' : 'not ready'`,
    `gs.info('Processed ' + n + ' records, ' + (ok ? 'all' : 'some'))`,
    `var url = 'https://x.example.com/' + 'hello there'`,
    `var msg = a / b > 2 ? 'big' : 'small'; if (state == 'closed') x = 1`,
  ]) {
    for (const place of Object.keys(STAND)) assert.equal(printed(text, place), text, `${place}: ${text}`);
  }
  // Nothing a ternary or a join does not touch changes: the readings differ from version 17 only by hiding more.
  for (const text of [`if (state == 'closed') x = 1`, `token = a == '' ? 1 : 2`]) {
    for (const reading of Object.keys(readNow)) assert.equal(readNow[reading](text), readV16[reading](text), `${reading}: ${text}`);
  }
});
