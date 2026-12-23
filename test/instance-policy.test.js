// B-966 (POLICY-KEYS): the instance policy's parser and decision, on this machine's side. test/prelude/policy.test.js holds
// the instance's side to the same table.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { check, parsePolicy, POLICY_MESSAGES } from "../build/instance-policy.js";
import { fingerprint } from "../build/approval/key-file.js";
import { generateKeyPairSync } from "node:crypto";
import { asksFor, expected, FP, OTHER_FP, POLICIES, UNREADABLE } from "./support/policy-table.mjs";

const textOf = (text) => (text === UNREADABLE ? undefined : text);

for (const [given, parsed] of POLICIES) {
  const text = textOf(given);
  test(`policy ${given === UNREADABLE ? "unreadable" : JSON.stringify(given)?.slice(0, 90)}`, () => {
    const { sha256, ...rest } = parsePolicy(text);
    assert.deepEqual(rest, parsed);
    const hashed = typeof text === "string" && parsed.present && text.length <= 4000;
    assert.equal(sha256, hashed ? createHash("sha256").update(text, "utf8").digest("hex") : null);
    for (const ask of asksFor(text)) assert.equal(check(text, ask), expected(parsed, text, ask), JSON.stringify(ask));
  });
}

const GOOD = `keys=${FP}; writes=story-only`;
const story = (text, signed = text) => check(text, { ask: "story", keyFp: FP, signed });
const open = (text, profileWrites = "story-only") => check(text, { ask: "open", keyFp: FP, profileWrites });

test("AC 1: the property × what asks, written out", () => {
  const read = (text) => check(text, { ask: "read" });
  const write = (text) => check(text, { ask: "write" });
  const table = [
    // text, open or resume, story POST, other write, read
    [null, "key", "key", null, null],
    ["", "key", "key", null, null],
    ["keys", "malformed", "malformed", "malformed", null],
    [`${GOOD}; bogus=1`, "malformed", "malformed", "malformed", null],
    ["knowledgeChecks=on", "malformed", "malformed", "malformed", null],
    ["knowledgeChecks=off", "malformed", "malformed", "malformed", "malformed"],
    ["mode=off;", "malformed", "malformed", "malformed", "malformed"],
    ["mode=of", "malformed", "malformed", "malformed", null],
    ["stories=off", "unsupported", "unsupported", "unsupported", null],
    ["mode=off", "mode", "mode", "mode", "mode"],
    ["mode=no-copy", "mode", "mode", "mode", "mode"],
    ["mode=no-copy; maxSessions=1", "malformed", "malformed", "malformed", "malformed"],
    ["mode=read-only", "unsupported", "unsupported", "unsupported", null],
    [GOOD, null, null, "writes", null],
    [`keys=${OTHER_FP}; writes=story-only`, "key", "key", "writes", null],
    [`keys=${FP}`, "story-only", null, null, null],
    ["writes=story-only", "key", "key", "writes", null],
  ];
  for (const [text, ...reasons] of table) assert.deepEqual([open(text), story(text), write(text), read(text)], reasons, String(text));
  assert.equal(story(`${GOOD} `, GOOD), "changed");
  assert.equal(story(`keys=${FP},${OTHER_FP}; writes=story-only`, GOOD), "changed");
});

test("AC 2: a frame opens only with both the policy's and the profile's writes=story-only", () => {
  assert.equal(open(GOOD), null);
  for (const profileWrites of [null, undefined, "", "any", true]) assert.equal(check(GOOD, { ask: "open", keyFp: FP, profileWrites }), "story-only");
  assert.equal(open(`keys=${FP}`), "story-only");
});

test("a value that is not a text could not be read: every ask is refused", () => {
  for (const value of [undefined, 0, 1, true, {}, [], ["mode=none"]])
    for (const ask of asksFor(GOOD)) assert.equal(check(value, ask), "malformed", `${String(value)} ${JSON.stringify(ask)}`);
});

test("a fingerprint B-913 makes is one the policy lists", () => {
  for (let i = 0; i < 20; i++) {
    const fp = fingerprint(generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" }).toString("base64"));
    assert.deepEqual(parsePolicy(`keys=${fp}`).keys, [fp]);
  }
});

test("every refusal names the property, says that no flag unlocks it and who sets it, and fits the wrapper's literal", () => {
  for (const [reason, message] of Object.entries(POLICY_MESSAGES)) {
    assert.match(message, /ai4snow\.policy/, reason);
    assert.match(message, /No flag unlocks this\. Nothing ran; tell the user\. The CLI never sets this property/, reason);
    assert.doesNotMatch(message, /['"\\\r\n]/, reason);
  }
});
