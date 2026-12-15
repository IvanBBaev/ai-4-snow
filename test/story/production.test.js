// B-969 (PROD-IN-FRAME; OD-54 I4-Q14): in a frame only an explicit `false` production property
// passes; a POST that reports `true` revokes the frame, and one that reports nothing pauses it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PRECONDITION_KINDS } from "../../build/errors.js";
import { validateFrame } from "../../build/story/frame.js";
import { OUTSIDE_FRAME, productionChange, productionFacts, productionInFrame } from "../../build/story/production.js";
import { FRAME, KINDS } from "../support/frame.mjs";

const UNKNOWN = [undefined, null, "", "unknown", "0", "garbage"];

test("the rule: only the parsed `false` passes", () => {
  assert.equal(productionInFrame("false"), null);
  assert.equal(productionInFrame("true").kind, "production");
  // Text nobody parsed is not `false`.
  for (const value of [...UNKNOWN, " False ", "FALSE", false]) assert.equal(productionInFrame(value).kind, "production-unknown", JSON.stringify(value));
  for (const value of ["true", undefined]) {
    const refusal = productionInFrame(value);
    assert.ok(PRECONDITION_KINDS.includes(refusal.kind));
    assert.equal(refusal.property, "glide.installation.production");
    assert.match(refusal.message, /glide\.installation\.production.*The CLI never sets this property: the person sets it to false in the instance UI/);
  }
});

const brief = (change) => [change.action, change.reason ?? change.refusal?.kind];

test("the transitions of a frame: `true` revokes, missing pauses, `false` goes on", () => {
  assert.deepEqual(productionChange("false", "false"), { action: "go-on" });
  assert.deepEqual(brief(productionChange("false", "true")), ["revoke", "production"]);
  for (const observed of UNKNOWN) assert.deepEqual(brief(productionChange("false", observed)), ["pause", "production-unknown"], JSON.stringify(observed));
});

test("a frame that does not hold `false` never goes on, and is not taken for a run outside a frame", () => {
  for (const held of [...UNKNOWN, "true"]) {
    assert.deepEqual(brief(productionChange(held, "false")), ["pause", "frame-production"], JSON.stringify(held));
    assert.deepEqual(brief(productionChange(held, undefined)), ["pause", "production-unknown"], JSON.stringify(held));
    assert.equal(productionChange(held, "true").action, "revoke", JSON.stringify(held));
  }
});

test("a change's message names the property and claims nothing about what the POST did: its answer may be cut short after a write", () => {
  for (const [held, observed] of [
    ["false", "true"],
    ["false", undefined],
    [undefined, "false"],
    ["true", "false"],
  ]) {
    const { message } = productionChange(held, observed);
    assert.match(message, /glide\.installation\.production/);
    assert.doesNotMatch(message, /nothing ran|did not run|nothing was written/i);
  }
  // The instance says `false` now: the message speaks of the frame's record only.
  assert.match(productionChange("true", "false").message, /^This frame does not record/);
});

test("outside a frame B-268's results stand: only `true` is refused", () => {
  assert.deepEqual(brief(productionChange(OUTSIDE_FRAME, "true")), ["refuse", "production"]);
  for (const observed of ["false", ...UNKNOWN]) assert.deepEqual(productionChange(OUTSIDE_FRAME, observed), { action: "go-on" }, JSON.stringify(observed));
});

test("the record holds the opening value and the one before it, as facts a frame's platform block takes", () => {
  const facts = productionFacts("false", "true");
  assert.deepEqual(facts, { production: { value: "false", source: "property" }, productionBefore: { value: "true", source: "property" } });
  for (const before of UNKNOWN) assert.equal(productionFacts("false", before).productionBefore.value, null, JSON.stringify(before));
  const plain = validateFrame(FRAME, KINDS);
  const reasons = (result) => (result.ok ? [] : result.problems);
  assert.deepEqual(reasons(validateFrame({ ...FRAME, platform: { ...FRAME.platform, ...facts } }, KINDS)), reasons(plain));
  assert.equal(plain.ok, true);
});
