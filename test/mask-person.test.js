// FIX-157: a person's free text (a `--reason`, a `--ticket`, a profile's ticket waiver) is read as a log line and then
// by the shape of its runs, whatever names stand around them (src/mask/person.ts), in the trailer (sanitiseReason), in
// the journal (maskLine) and when `history show` prints a line (maskShown), an older one too. Offline.
import { test } from "node:test";
import assert from "node:assert/strict";
import { maskLine } from "../build/history.js";
import { maskShown } from "../build/history-view.js";
import { MARKER } from "../build/mask/index.js";
import { sanitiseReason } from "../build/reason.js";
import { assertLinear } from "./support/timing.mjs";

// Each planted value's halves apart, so that no committed line looks like a credential.
const half = (a, b) => [a, b].join("");

/** Values of a secret's shape with no name next to them: what the log-line reading keeps in text that names no secret. */
const BARE = {
  "base62, both cases": half("Zq7Kw9VQGfbU", "2xLmP4nR8sT1"),
  "base62 of 20": half("Zq7Kw9VQGf", "bU2xLmP4nR"),
  "lower-case letters and digits": half("kq8mz3vx0p2r", "t9w4y6b1n5c7"),
  "hex of 64": half("9f86d081884c7d659a2feaa0c55ad015", "a3bf4f1b2b0b822cd15d6c15b0f00a08"),
  "upper-case hex of 32": half("9F86D081884C7D65", "9A2FEAA0C55AD015"),
  "base64 with + and /": half("Zq7+Kw9/VQGfbU2xLmP4", "nR8sT1aB3cD5eF6gH7iJ="),
  "base64url with - and _": half("Zq7-Kw9_VQGfbU2xLmP4", "nR8sT1aB3cD5eF6gH7iJ"),
};
/** Credentials by their own shape and a name with its value: what the log-line reading already masked (B-250, B-240). */
const NAMED = {
  "a vendor token": half(["gh", "p_"].join(""), "Zq7Kw9VQGfbU2xLmP4nR8sT1aB3cD5eF6gH7"),
  "a chat token": half(["xo", "xb-"].join(""), "1234567890-0987654321-AbCdEfGhIjKlMnOpQrStUvWx"),
  "an access key id": half(["AK", "IA"].join(""), "Q3EGRIVIRZMDHKJ7"),
};
const PAIR = half("hunt", "er2-pl4nted");

/** Texts with planted values, each value in a sentence that names no secret, and where each stands. */
function planted() {
  const texts = [];
  for (const [shape, value] of Object.entries(BARE))
    for (const text of [
      `deploy fix ${value}`,
      value,
      `see (${value}) for it`,
      `CHG0001,${value}`,
      `INC0001:${value}`,
      `https://files.example.com/s/${value}?share=${value}`,
    ])
      texts.push({ shape, text, values: [value] });
  for (const [shape, value] of Object.entries(NAMED)) texts.push({ shape, text: `notify ${value} then rotate`, values: [value] });
  texts.push({ shape: "a name and its value", text: `retry with password=${PAIR} now`, values: [PAIR] });
  texts.push({ shape: "a name and its value", text: `api_key: ${PAIR}`, values: [PAIR] });
  return texts;
}

/** The ordinary reasons and tickets of the measurement (docs/backlog/FIX-157.md): kept as written. */
const ORDINARY = [
  "Fix the login bug for INC0012345",
  "CHG0031337",
  "see https://example.com/docs/page?id=42",
  "update x_acme_ui_api_v2_ref table",
  "rename update_set_2026_12_16_release",
  "revert commit 9f86d08",
  "record 9d385017c611228701d22104cc95c371",
  "GUID 3f2504e0-4f89-11d3-9a0c-0305e82c3301",
  "per KB0012345 and PRB0040001",
  "user@example.com asked",
  "sys_user_has_role cleanup",
  "x_acme_integration_hub_spoke_v2",
  "ai-4-snow-fix-157",
  "2026-12-16T13:18:32Z",
  "release-2026.12.16-rc1",
  "u_rotation_job_2_step_3_of_4",
  "getUserById2FactorAuth",
  "CamelCaseIdentifierWithManyWords",
  "x_acme_cmdb_ci_server_check_2026",
  "INC0012345,INC0012346,INC0012347",
  "sc_req_item_variables_v2_fix_3",
  "sys_script_include_v3_2_1",
  "it's the user's fix (see KB0012345)",
];

/** A started line as the CLI writes it, its reason, ticket and waiver all `text`. */
const startedLine = (text) => ({ v: 3, kind: "started", id: "r1", command: "run", flags: {}, reason: text, ticket: text, ticketWaiver: text });

/** What each place keeps of a person's text: the trailer's part, the journal's three fields, and what `history show` prints of a line written without the reading. */
function kept(text) {
  const line = maskLine(startedLine(text));
  const older = maskShown({ id: "r1", started: startedLine(text) }).started;
  return {
    trailer: [sanitiseReason(text)],
    journal: [line.reason, line.ticket, line.ticketWaiver],
    "history show": [older.reason, older.ticket, older.ticketWaiver],
  };
}

test("FIX-157: a bare value of a secret's shape in a reason, a ticket or a waiver shows neither in the trailer, nor in the journal, nor in history show", () => {
  const shown = [];
  for (const { shape, text, values } of planted())
    for (const [where, texts] of Object.entries(kept(text)))
      for (const value of values) if (texts.some((t) => t.includes(value))) shown.push(`${where}, ${shape}: ${text} => ${texts[0]}`);
  assert.deepEqual(shown, []);
  // The words around a value stay, and the value is one marker.
  assert.equal(sanitiseReason(`deploy fix ${BARE["base62, both cases"]}`), `deploy fix ${MARKER}`);
  assert.equal(sanitiseReason(`CHG0001,${BARE["hex of 64"]}`), `CHG0001,${MARKER}`);
  assert.equal(sanitiseReason(`https://files.example.com/s/${BARE["hex of 64"]}`), `https://files.example.com/s/${MARKER}`);
  // A run that holds a word no program's names are like goes whole, a URL's host and path with it, so that no part of a
  // base64 value shows before its `/` or `+`; its `=` padding, which says nothing, stays outside the run.
  assert.equal(sanitiseReason(`https://files.example.com/s/${BARE["base62, both cases"]}`), `https:${MARKER}`);
  assert.equal(sanitiseReason(`key ${BARE["base64 with + and /"]} end`), `key ${MARKER}= end`);
});

test("FIX-157: an ordinary reason or ticket is kept as written in the trailer, the journal and history show", () => {
  const changed = [];
  for (const text of ORDINARY)
    for (const [where, texts] of Object.entries(kept(text)))
      if (texts.some((t) => t !== text)) changed.push(`${where}: ${text} => ${texts.find((t) => t !== text)}`);
  assert.deepEqual(changed, []);
});

test("FIX-157: what it masks of ordinary text, fail closed: a full 40-hex commit id, as a token of that shape is, a name a digit parts into short pieces, and a name that holds a date", () => {
  const sha = half("9f86d081884c7d659a2f", "eaa0c55ad015a3bf4f1b");
  assert.equal(sanitiseReason(`revert ${sha}`), `revert ${MARKER}`);
  assert.equal(maskLine(startedLine(`revert ${sha}`)).reason, `revert ${MARKER}`);
  for (const name of ["getUserById2Name", "release-2026-12-16-hotfix-notes"]) assert.equal(sanitiseReason(`fix ${name}`), `fix ${MARKER}`, name);
  // A short commit id stays.
  assert.equal(sanitiseReason("revert 9f86d08"), "revert 9f86d08");
});

test("FIX-157: what SECURITY.md names as still showing: a value shaped like a GUID or a sys_id, and one of letters of one case only", () => {
  for (const value of [
    half("a3f2504e-4f89-11d3", "-9a0c-0305e82c3301"),
    half("a8f98bb0eb320100", "45e1a5115206fe3a"),
    half("ZQUJWKSMVPHY", "TXGBNRCADFEL"),
    half("qzvkxmpwjtrh", "bnlcgfdsyaue"),
  ])
    assert.equal(sanitiseReason(`deploy ${value}`), `deploy ${value}`, value);
});

test("FIX-157: a line written now prints as it was written, and masking a person's text again changes nothing", () => {
  for (const text of [...planted().map((p) => p.text), ...ORDINARY]) {
    const line = maskLine(startedLine(sanitiseReason(text)));
    assert.deepEqual(maskLine(line), line, text);
    assert.deepEqual(maskShown(line), line, text);
    assert.equal(sanitiseReason(line.reason), line.reason, text);
  }
});

test("FIX-157: a suppression's reason in a blocked line is a person's text too, read the same way when written and when shown", () => {
  const value = BARE["lower-case letters and digits"];
  const blocked = {
    v: 3,
    kind: "blocked",
    id: "b1",
    command: "run",
    instance: "dev",
    decision: "blocked",
    failure: "blocked",
    message: "refused",
    flags: {},
    analysis: { engine: "e", decision: "blocked", findings: [], suppressions: [{ rule: "R", line: 1, reason: `approved ${value}` }] },
  };
  const line = maskLine(blocked);
  assert.equal(line.analysis.suppressions[0].reason, `approved ${MARKER}`);
  assert.equal(maskShown({ id: "b1", blocked }).blocked.analysis.suppressions[0].reason, `approved ${MARKER}`);
  assert.deepEqual(maskShown(line), line);
});

test("FIX-157: the reading of a person's text is linear in its length", () => {
  const unit = (i) => `deploy Zq7m${i.toString(36)}Kw9VQGfbU2xLmP4 to x_acme_ui_api_v2_ref, CHG00${i}, https://example.com/a?b=${i} `;
  const input = (size) => {
    let text = "";
    for (let i = 0; text.length + unit(i).length <= size; i++) text += unit(i);
    return text;
  };
  const reason = (text) => maskLine(startedLine(text)).reason;
  const masked = assertLinear((text) => (reason("x"), reason(text)), input, [1 << 12, 1 << 16], 10, "a person's text");
  assert.doesNotMatch(masked, /Zq7m[0-9a-z]+Kw9/);
});
