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
import { maskAsVersion12 } from "../build/mask/text.js";
import { gluedPieces, mulberry32, queryArguments, showing } from "./support/mask-corpus.mjs";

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
  // count is a change of the masking, to be looked at and pinned again).
  assert.deepEqual(shown, {
    "the journal's script": { argument: 0, receiver: 0, untargeted: 185 },
    "a condition": { argument: 0, receiver: 0, untargeted: 186 },
    "a log line": { argument: 0, receiver: 0, untargeted: 186 },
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
  // A change of a count is a change of the masking: look at what shows, and pin it again. A condition that is no code
  // that parses, an encoded query and a log line keep the reading before by construction: there the residue is theirs.
  assert.deepEqual(shown, { "the journal's script": 11, "a condition": 603, "an encoded query": 127, "a log line": 376 });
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
