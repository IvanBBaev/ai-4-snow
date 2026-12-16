// FIX-144: a journal script that names a secret, and a condition whose reading as code leaves code that parses and
// names a secret, is read as code, as a log line and, where it holds a literal that starts as an encoded query's term,
// as code that masks one in a call's argument; what any reading hides stays hidden (src/mask/text.ts mergeReadings).
// Offline. The generators (test/support/mask-corpus.mjs) are seeded: one seed always draws the same texts. The property
// that the merge hides what each reading hides is in test/mask-merge-union.test.js, so that each file stays short.
import { test } from "node:test";
import assert from "node:assert/strict";
import { maskLine } from "../build/history.js";
import { maskShown } from "../build/history-view.js";
import { MARKER, maskLogLine, maskScript, maskText } from "../build/mask/index.js";
import { maskAsVersion12, maskAsVersion13, maskAsVersion14, maskAsVersion15 } from "../build/mask/text.js";
import { afterGroup, comparedLiteral, gluedPieces, mulberry32, queryArguments, showing } from "./support/mask-corpus.mjs";

const M = MARKER;

/**
 * Where a value that shows stands: 1, in a string argument of a call that is a secret-named name's value
 * (`u_api_key=<value>gr.addEncodedQuery("u_secret=<value>^…")`); 2, glued onto the next statement's receiver
 * (`u_token=<value>gr.query()`); else where no rule targets it, a bare literal between statements.
 */
const SECRET_LABEL = "(?:password|passwd|pwd|passphrase|secret|token|api_?key|apiKey|private_key|client_secret|access_token)";
const IN_ARGUMENT = new RegExp(`${SECRET_LABEL}\\s*(?:===?|!==?|:=|=|:)\\s*(?:<o>)?[\\w$.]*\\(\\s*(['"])[^'"]*<V>`, "i");
const GLUED_RECEIVER = /(?:=|:)\s*<V>[A-Za-z_$]/;
const placeOf = (shape) => (IN_ARGUMENT.test(shape) ? "argument" : GLUED_RECEIVER.test(shape) ? "receiver" : "untargeted");

test("in glued text that parses, a value in a call's argument or glued onto the next receiver shows in no reading: FIX-002's glued pieces and seeds (FIX-144)", () => {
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
  // count is a change of the masking, to be looked at and pinned again). A condition and a log line read every literal by
  // its shape since FIX-148 (186 before); the journal's script does not.
  assert.deepEqual(shown, {
    "the journal's script": { argument: 0, receiver: 0, untargeted: 185 },
    "a condition": { argument: 0, receiver: 0, untargeted: 9 },
    "a log line": { argument: 0, receiver: 0, untargeted: 9 },
  });
});

test("a value glued to code or in a call's argument shows neither in the journal's script, written or masked again on read, nor in a condition (FIX-144)", () => {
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

test("encoded queries in a call's argument, a value only where a rule should find it: what shows in each reading is pinned (FIX-144)", () => {
  const readings = {
    "the journal's script": (text) => maskScript(text).value,
    "a condition": (text) => maskText(text),
    "an encoded query": (text) => maskText(text, "query"),
    "a log line": (text) => maskLogLine(text).value,
  };
  const shown = Object.fromEntries(Object.keys(readings).map((reading) => [reading, 0]));
  let planted = 0;
  for (const seed of [11, 22, 33]) {
    const next = queryArguments(seed, true);
    for (let i = 0; i < 600; i++) {
      const { text, values } = next();
      planted += values.length;
      for (const [reading, mask] of Object.entries(readings)) shown[reading] += showing(mask(text), values).length;
    }
  }
  assert.ok(planted > 4000, `${planted} values planted`);
  // A change of a count is a change of the masking: look at what shows, and pin it again. An encoded query keeps the
  // reading before by construction; a condition that does not parse and a log line read the third way since FIX-147
  // (603 and 376 before), and what shows there is in a call's second argument or in code this class does not name.
  // FIX-148 (9, 63, 127 and 36 before): a group's literals and a value after a group are read, and in a condition and a log line every literal by its shape; the rest is shapeless (FIX-157's limit).
  assert.deepEqual(shown, { "the journal's script": 8, "a condition": 58, "an encoded query": 125, "a log line": 34 });
});

test("the review's examples: a value that the masking before showed, or that the first reading of round 1 showed, shows in no reading of the code (FIX-144)", () => {
  // Each value's halves apart, so that no committed line looks like a credential.
  const digits = ["9182", "73645"].join("");
  const key = ["Zq7Rt", "4Mx8Q"].join("");
  const glued = ["Zq7Gh", "2Kx9W"].join("");
  const term = ["qzvtr", "kbnwm"].join("");
  const hex = ["a13f6ae0", "4e4c91af"].join("");
  const fields = (text) => ({
    "written to the journal": maskLine({ kind: "started", script: text }).script,
    "masked again on read": maskScript(text, true).value,
    // A line an older masking wrote, printed by history show (FIX-119).
    "history show": maskShown({ kind: "started", script: text, scriptMasked: true, maskVersion: 9 }).script,
    "a condition": maskText(text),
  });
  const examples = [
    // The first reading must be the one before: its three passes do not settle here, so all of it is one marker.
    [`pwd=abc("activeNOT^NQu_tokenSTARTSWITH${term}"); token=("^")+'${digits}'`, [digits, term]],
    // Text that does not parse takes the first reading alone: it must be the one before too.
    [`sessionToken = abc('activeNOTu_api_key>x')${digits}`, [digits]],
    [`private_key=current.x["NQu_client_secret=/abc=^${digits}"`, [digits]],
    // A secret in a log-style argument of a call glued to a value: the reading as a log line hides it.
    [`u_password=${glued}gs.info('api_key: ${key}');`, [glued, key]],
    [`token=${glued}x.y("secret: ${key}");`, [glued, key]],
    [`u_secret=${glued}gs.info('{"api_key":"${key}"}');`, [glued, key]],
    [`var token = gr.addEncodedQuery('u_token=${key}'); gr.deleteMultiple();`, [key]],
    [`x = (tokenLIKE${key.slice(0, 5)}/${key.slice(5, 8)})('${hex}');`, [hex]],
  ];
  const shown = [];
  for (const [text, values] of examples)
    for (const [field, masked] of Object.entries(fields(text))) if (showing(masked, values).length > 0) shown.push(`${field}: ${text} => ${masked}`);
  assert.deepEqual(shown, []);
  // The run's log lines keep the masking before by construction: here the value after the query term is masked.
  assert.ok(!maskLogLine(examples[2][0]).value.includes(digits), maskLogLine(examples[2][0]).value);
  // Over-masking that is accepted: read as a log line, a call that is a secret-named name's value goes with the value,
  // and after a query term that ends its literal, the rest of the line (the call's findings stay on a blocked line).
  assert.equal(maskScript("var token = gr.deleteMultiple();").value, `var token = ${M};`);
  assert.equal(maskScript("var token = gr[m]();").value, `var token = ${M};`);
  assert.equal(maskScript(examples[6][0]).value, `var token = ${M}'u_token=${M}'${M}`);
  assert.equal(
    maskScript("var token = gr.addEncodedQuery('active=true');\ngr.deleteMultiple();").value,
    `var token = ${M}'active=true');\ngr.deleteMultiple();`,
  );
});

test("a condition masks to itself: a secret's term with every operator of a query, CONTAINS and SAMEAS too, values with `+`, `/` and `=` and parts that start with a digit, in code and alone (FIX-144)", () => {
  const random = mulberry32(4120);
  const int = (n) => Math.floor(random() * n);
  const pick = (xs) => xs[int(xs.length)];
  const AL = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const part = () => `${random() < 0.4 ? int(10) : ""}${Array.from({ length: 1 + int(5) }, () => AL[int(AL.length)]).join("")}`;
  const value = () => `${Array.from({ length: 1 + int(3) }, part).join(pick(["+", "/", "=", "/"]))}${random() < 0.3 ? "=" : ""}`;
  const OPERATORS = ["=", "!=", "LIKE", "NOT LIKE", "STARTSWITH", "ENDSWITH", "IN", "NOT IN", ">=", "<", "CONTAINS", "DOES NOT CONTAIN", "SAMEAS"];
  const NAMES = ["token", "u_token", "password", "api_key", "secret", "u_api_key", "client_secret"];
  const hex = () => Array.from({ length: 16 }, () => "0123456789abcdef"[int(16)]).join("");
  const shapes = [
    (term) => `if (${term}) y();`,
    (term) => `x = (${term})('${hex()}');`,
    (term) => `${term}^active=true`,
    (term) => `gr.addEncodedQuery('${term}^state=1');`,
    (term) => `var ok = ${term};`,
    (term) => term,
  ];
  const changed = [];
  for (let i = 0; i < 3000; i++) {
    const text = pick(shapes)(`${pick(NAMES)}${pick(OPERATORS)}${value()}`);
    for (const [mode, input] of [
      ["text", text],
      ["query", text],
      ["query", `javascript:${text}`],
    ]) {
      const once = maskText(input, mode);
      if (maskText(once, mode) !== once) changed.push(`${mode}: ${input} => ${once} => ${maskText(once, mode)}`);
    }
  }
  assert.deepEqual(changed, []);
});

test("a script that does not parse is not read the third way, so it keeps its outline, which masks to itself, and is no one marker (FIX-144)", () => {
  // The values' halves apart, so that no committed line looks like a credential.
  const [term, key, compared] = [
    ["qzvad", "hsyphed"],
    ["Mznm72Qq", "Qm+Ce/k6n="],
    ["Zq7nm7", "3xKyYd"],
  ].map((halves) => halves.join(""));
  const script = `this.u_token=decodeURIComponent(\`ORname<1^NQu_token>=${term}\`)gr.addQuery('u_secret', '${key}'); if (current.u_client_secret == '${compared}') y();`;
  // Read without the outline, the third reading did not settle here, and the whole script was one marker.
  const written = maskLine({ kind: "started", script });
  assert.equal(written.script, `this.u_token=${M}\`${M}\`)gr.addQuery('u_secret', '${M}'); if (${M} == '${M}') ${M}();`);
  // Masked again on read, as history show reads a line written now (FIX-119), it reads as it was written.
  assert.equal(maskScript(written.script, true).value, written.script);
  assert.equal(maskShown(written).script, written.script);
});

test("each round decides the third reading on the text it reads: a script that does not parse, whose masked text parses and holds a query's term, is written as history show prints it (FIX-144)", () => {
  const key = ["Zq7Rt", "4Mx8Q"].join("");
  // `current.u_client_secret:` is no label, so the script is cut to its outline; masked, `[M]:[M] + …` is one.
  const written = maskLine({ kind: "started", script: `current.u_client_secret:x + gr.addEncodedQuery('u_token=${key}=')` });
  // Before, it was written as `[M]:[M] + …('u_token=[M]=')` and printed as `[M] + …('u_token=[M]')`.
  assert.equal(written.script, `${M} + gr.addEncodedQuery('u_token=${M}')`);
  assert.equal(maskScript(written.script, true).value, written.script);
  assert.equal(maskShown(written).script, written.script);
});

test("history show reads a line an older masking wrote the third way wherever it holds a query's term, also where that masking left code that does not parse (FIX-144)", () => {
  // The values' halves apart, so that no committed line looks like a credential.
  const digits = ["9182", "73645"].join("");
  const term = ["qzvtr", "kbnwm"].join("");
  // Lines as the masking before FIX-144 (version 9) wrote them: the query's term in the call's argument kept, and code
  // after it that no longer parses (a compared `!new X()` kept as `[M] X()`, a regular expression without its end).
  const lines = [
    [`var token = ${M} + gr.get('u_passwordLIKE${digits}'); if (current.u_api_key == ${M} X()) y();`, digits],
    [`var x_api_key = ${M} + gs.getProperty('u_passwordNOT IN${term}').toString();\n/token=${M}.test(s);`, term],
  ];
  for (const [script, value] of lines) {
    const shown = maskShown({ kind: "started", script, scriptMasked: true, maskVersion: 9 }).script;
    assert.ok(!shown.includes(value), shown);
  }
});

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
  assert.equal(maskScript(texts[0]).value, `token = gs.info('pwd: ${M}')`);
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

const readNow = {
  "the journal's script": (text) => maskScript(text).value,
  "a condition": (text) => maskText(text),
  "a log line": (text) => maskLogLine(text).value,
};
const readV14 = {
  "the journal's script": (text) => maskAsVersion14(text, "script"),
  "a condition": (text) => maskAsVersion14(text, "text"),
  "a log line": (text) => maskAsVersion14(text, "log"),
};
const readV15 = {
  "the journal's script": (text) => maskAsVersion15(text, "script"),
  "a condition": (text) => maskAsVersion15(text, "text"),
  "a log line": (text) => maskAsVersion15(text, "log"),
};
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
  for (const text of [`log = gs.info('the weather is fine')`, `gs.info('pwd: x')`.replace("x", M)]) {
    for (const mask of Object.values(readNow)) assert.equal(mask(text), text);
  }
});

test("every literal argument of a call in a secret's value that no reading places is masked whole, in any position and every reading (FIX-147)", () => {
  const digits = ["9182", "73645"].join("");
  const texts = [
    [`token = fn(a, '${digits}')`],
    [`token = gr.get('u_x', '${digits}')`],
    [`token = gr.addQuery('u_x', '=', '${digits}')`],
    [`token = gs.getProperty('x.api_key')`],
  ];
  for (const [text] of texts) {
    for (const [reading, mask] of Object.entries(readNow)) {
      const masked = mask(text);
      assert.ok(!masked.includes(digits), `${reading}: ${masked}`);
      assert.ok(!/u_x|api_key/.test(masked), `${reading}: ${masked}`);
      assert.equal(reading === "the journal's script" ? maskScript(masked, true).value : mask(masked), masked, `${reading} twice`);
    }
  }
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

test("the shapes after a group show in no reading over generated texts, nothing that version 14 hides shows, and the changes are counted (FIX-148)", () => {
  const MARKERS = /\[REDACTED:[a-z]+\]/g;
  const markers = (text) => (text.match(MARKERS) ?? []).length;
  const shown = { "version 14": 0, "version 15": 0 };
  const extra = Object.fromEntries(Object.keys(readNow).map((reading) => [reading, 0]));
  const extraIn = { "the shapes' family": { ...extra }, "FIX-002's and the query families": { ...extra } };
  let lost = 0;
  let texts = 0;
  const families = [
    ...[1, 2, 3, 4].map((seed) => ["the shapes' family", afterGroup(seed)]),
    ...[11, 12, 13].flatMap((seed) => ["gluedfrag", "glued14"].map((family) => ["FIX-002's and the query families", gluedPieces(seed, family)])),
    ...[11, 12, 13, 14, 15, 16].map((seed) => ["FIX-002's and the query families", gluedPieces(seed, "gluedlog")]),
    ...[101, 202, 303].map((seed) => ["FIX-002's and the query families", queryArguments(seed, false)]),
  ];
  for (const [family, next] of families) {
    for (let i = 0; i < (family === "the shapes' family" ? 750 : 300); i++) {
      const { text, values } = next();
      texts++;
      for (const reading of Object.keys(readNow)) {
        const now = readV15[reading](text);
        const before = readV14[reading](text);
        for (const value of values) {
          if (now.includes(value) && !before.includes(value)) lost++;
          if (family === "the shapes' family") {
            if (before.includes(value)) shown["version 14"]++;
            if (now.includes(value)) shown["version 15"]++;
          }
        }
        extraIn[family][reading] += Math.max(0, markers(now) - markers(before));
        const latest = readNow[reading](text);
        assert.equal(reading === "the journal's script" ? maskScript(latest, true).value : readNow[reading](latest), latest, `${reading} twice: ${text}`);
      }
    }
  }
  assert.equal(texts, 3000 + 4500);
  assert.equal(lost, 0);
  assert.ok(shown["version 14"] > 0, "the class shows in version 14");
  assert.equal(shown["version 15"], 0);
  // Markers that version 15 puts in beyond version 14's: over-masking and the values themselves; the first family plants the shapes on purpose.
  assert.deepEqual(extraIn, EXTRA_MARKERS);
});

const EXTRA_MARKERS = {
  "FIX-002's and the query families": { "the journal's script": 4, "a condition": 454, "a log line": 437 },
  "the shapes' family": { "the journal's script": 717, "a condition": 1732, "a log line": 1447 },
};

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
  for (const text of [
    `if (state == 'closed') x = 1`,
    `var token = abc; if (state == 'closed') x = 1`,
    `token = a == '' ? 1 : 2`,
    `token = a == null ? 1 : 2; if (b == 'hello world') c()`,
    `var count = n == 'hello'\nif (status != 'ready') go()`,
  ]) {
    for (const reading of Object.keys(readNow)) assert.equal(readNow[reading](text), readV15[reading](text), `${reading}: ${text}`);
  }
  for (const text of [`if (state == 'closed') x = 1`, `var count = n == 'hello'\nif (status != 'ready') go()`])
    for (const place of Object.keys(STAND)) assert.equal(printed(text, place), text, `${place}: ${text}`);
});

test("the comparisons in a secret's value show in no reading over generated texts, nothing that version 15 hides shows, and the changes are counted (FIX-149)", () => {
  const markers = (text) => (text.match(/\[REDACTED:[a-z]+\]/g) ?? []).length;
  const shown = { "version 15": 0, "version 16": 0 };
  const extra = Object.fromEntries(Object.keys(readNow).map((reading) => [reading, 0]));
  const extraIn = { "the comparisons' family": { ...extra }, "FIX-002's, the query and the group families": { ...extra } };
  let lost = 0;
  let texts = 0;
  const families = [
    ...[1, 2, 3, 4].map((seed) => ["the comparisons' family", comparedLiteral(seed)]),
    ...[11, 12, 13].flatMap((seed) => ["gluedfrag", "glued14"].map((family) => ["FIX-002's, the query and the group families", gluedPieces(seed, family)])),
    ...[11, 12, 13, 14, 15, 16].map((seed) => ["FIX-002's, the query and the group families", gluedPieces(seed, "gluedlog")]),
    ...[101, 202, 303].map((seed) => ["FIX-002's, the query and the group families", queryArguments(seed, false)]),
    ...[1, 2, 3, 4].map((seed) => ["FIX-002's, the query and the group families", afterGroup(seed)]),
  ];
  for (const [family, next] of families) {
    for (let i = 0; i < (family === "the comparisons' family" ? 750 : 300); i++) {
      const { text, values } = next();
      texts++;
      for (const reading of Object.keys(readNow)) {
        const now = readNow[reading](text);
        const before = readV15[reading](text);
        for (const value of values) {
          if (now.includes(value) && !before.includes(value)) lost++;
          if (family === "the comparisons' family") {
            if (before.includes(value)) shown["version 15"]++;
            if (now.includes(value)) shown["version 16"]++;
          }
        }
        extraIn[family][reading] += Math.max(0, markers(now) - markers(before));
        assert.equal(reading === "the journal's script" ? maskScript(now, true).value : readNow[reading](now), now, `${reading} twice: ${text}`);
      }
    }
  }
  assert.equal(texts, 3000 + 4500 + 1200);
  assert.equal(lost, 0);
  assert.ok(shown["version 15"] > 0, "the class shows in version 15");
  assert.equal(shown["version 16"], 0);
  // Markers that version 16 puts in beyond version 15's: the first family plants the shapes on purpose, the others are over-masking.
  assert.deepEqual(extraIn, COMPARED_MARKERS);
});

const COMPARED_MARKERS = {
  "FIX-002's, the query and the group families": { "the journal's script": 63, "a condition": 74, "a log line": 67 },
  "the comparisons' family": { "the journal's script": 367, "a condition": 709, "a log line": 636 },
};
