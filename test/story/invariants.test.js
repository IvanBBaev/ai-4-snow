// B-903: direction D8's four rules (OD-29; OD-52 I4-F2; story-v1 §16) as invariant tests over every run of the walking
// skeleton, and I4-F1's core (one engine, the never list in code, a journal without values, `synthetic` only; OD-57).
// Each rule holds over S0, S1 and their stopped runs, and fails on a run planted to break it.
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { checkFrame } from "../../build/story/frame.js";
import { s0, s1, stepsOf } from "../../build/story/flow.js";
import { DOCUMENTATION, createHarness, core, mutate, rule1, rule2, rule3, rule4, runStory } from "../support/story-deps.mjs";

/** Every run of this file: S0, then S1 on one instance, and S0 and S1 each stopped at two points of their flow (the skeleton test stops at the rest). */
const runs = [];
let harness;

before(async () => {
  harness = await createHarness();
  runs.push(await harness.run(s0()), await harness.run(s1(DOCUMENTATION)));
  for (const story of [s0(), s1(DOCUMENTATION)]) {
    const steps = stepsOf(story);
    const at = (name, nth = 0) => steps.map((step, index) => (step.name === name ? index : -1)).filter((index) => index >= 0)[nth];
    // A stop before an apply, and one before a CHECK, which runs after the stop (B-906's matrix).
    for (const stopBefore of [at("apply", 1), at("verify")]) runs.push((await runStory(story, { stopBefore })).run);
  }
});

const holds = (rule) => {
  for (const run of runs)
    assert.deepEqual(rule(run), [], `${run.story}: ${run.flow.records.find((record) => record.argv?.includes("the stop invariant"))?.index ?? "unstopped"}`);
};
/** A copy of a run with its record changed entry by entry. */
const edited = (run, edit) => ({ ...run, record: run.record.map((entry) => edit(structuredClone(entry)) ?? entry) });
const firstWrite = (run) => run.record.findIndex((entry) => entry.what === "post" && entry.kind === "write");
/** The operations of a step's change set as the agent wrote it, or of every step. */
const opsOf = (run, step) =>
  run.record
    .filter((entry) => entry.what === "file" && (step === undefined ? entry.file.startsWith("changes/") : entry.file === `changes/${step}.json`))
    .flatMap((entry) => entry.doc.ops);
/** How a card names an operation's target (B-912): an insert by its ref and new id, a {ref} by its ref and id, a {sysId} by its id alone. */
const formatOf = (op) => (op.op === "insert" ? "insert" : `${op.op} {${Object.keys(op.target)[0]}}`);
/**
 * A copy of a run whose card for a step does not name its operation `at`'s target. Every occurrence of the names rule 2
 * looks for (the ref, and the short sys_id: B-912's first 8 characters) goes from the card's text, wherever it stands,
 * the random key's fingerprint and the hashes included; the placeholder is no name's character, so no seam joins one.
 */
function untarget(run, step, at) {
  const op = opsOf(run, step)[at];
  const target = op.op === "insert" ? { ref: op.ref } : op.target;
  const ids = new Map(run.journal.filter((line) => line.type === "ledger").flatMap((line) => line.entries.map((entry) => [entry.ref, entry.sysId])));
  const names = "sysId" in target ? [target.sysId.slice(0, 8)] : [target.ref, ids.get(target.ref).slice(0, 8)];
  const hash = run.journal.find((line) => line.type === "card" && line.step === step).cardHash;
  const mutant = edited(run, (entry) => {
    if (entry.what === "shown" && entry.verb === "story approve" && !entry.secret && entry.text.includes(`story "${run.story}" · step "${step}" ·`))
      entry.text = names.reduce((text, name) => text.replaceAll(name, "…"), entry.text);
    return entry;
  });
  return { op, hash, mutant };
}

test("rule 1: the person approves the plan and the frame with a signature; without it nothing is written", () => {
  holds(rule1);
  const [clean] = runs;
  const unsigned = { ...clean, record: clean.record.filter((entry) => !(entry.what === "signed" && entry.type === "frame")) };
  assert.match(rule1(unsigned).join("\n"), /without a frame the person signed/);
  const replanned = edited(clean, (entry) => {
    if (entry.what === "file" && entry.file === "plan.md") entry.text = `${entry.text}\nanother line\n`;
    return entry;
  });
  assert.match(rule1(replanned).join("\n"), /plan is not the one the frame signs/);
});

test("rule 2: before every change the person sees exactly what will change and signs that card alone; per step, never zero", () => {
  holds(rule2);
  const [clean, s1Clean] = runs;
  assert.match(rule2(mutate(clean, "signature")).join("\n"), /without exactly one signature/);
  assert.match(rule2(mutate(clean, "preview")).join("\n"), /without its preview and card/);
  assert.match(rule2(mutate(clean, "check")).join("\n"), /not verified before the next/);
  const write = clean.record[firstWrite(clean)];
  const twice = { ...clean, record: [...clean.record, structuredClone(write)] };
  assert.match(rule2(twice).join("\n"), /applied twice/);
  const unseen = edited(clean, (entry) => {
    if (entry.what === "shown" && entry.verb === "story approve" && !entry.secret) entry.text = "Type the code to sign: ";
    return entry;
  });
  assert.match(rule2(unseen).join("\n"), /without the person seeing every change/);
  const untargeted = untarget(clean, "c3", 0).mutant;
  assert.match(rule2(untargeted).join("\n"), /without the person seeing every change/, "a remove whose target the card does not show");
  // Each format a card names a target in, stripped on a card of its own; a format the runs' cards hold and this list does not fails here.
  const formats = { insert: [clean, "c1", 2], "update {ref}": [clean, "c2", 0], "remove {ref}": [clean, "c3", 0], "update {sysId}": [s1Clean, "c2", 0] };
  assert.deepEqual(Object.keys(formats).sort(), [...new Set([clean, s1Clean].flatMap((run) => opsOf(run)).map(formatOf))].sort());
  for (const [format, [run, step, at]] of Object.entries(formats)) {
    const { op, hash, mutant } = untarget(run, step, at);
    assert.equal(formatOf(op), format);
    assert.deepEqual(
      rule2(mutant),
      [`card ${hash.slice(0, 12)} signed without the person seeing every change it makes`],
      `${format}: a target the card does not show`,
    );
  }
  const elsewhere = edited(clean, (entry) => {
    if (entry.what === "post" && entry.verb === "story verify") entry.writes = 1;
    return entry;
  });
  assert.match(rule2(elsewhere).join("\n"), /wrote outside story apply/);
});

test("rule 3: anyone stops, only the person resumes, no agent POST in between; every step is journaled and every apply reversible", () => {
  holds(rule3);
  const [clean] = runs;
  assert.match(rule3(mutate(clean, "resume")).join("\n"), /an agent POST \(story preview s0/);
  const selfResumed = edited(clean, (entry) => {
    if (entry.what === "signed" && entry.type === "frame-event" && entry.x.event === "resume") entry.actor = "agent";
    return entry;
  });
  assert.match(rule3(selfResumed).join("\n"), /a resume at line \d+ the person did not sign/);
  assert.match(rule3(mutate(clean, { line: 5 })).join("\n"), /chain breaks at line 5/);
  assert.match(rule3(mutate(clean, { line: clean.journal.length })).join("\n"), /the journal ends at line/);
  const unwritten = { ...clean, journal: clean.journal.filter((line) => line.type !== "posting") };
  assert.match(rule3(unwritten).join("\n"), /without its intent and posting lines before it/);
  const unrecorded = { ...clean, journal: clean.journal.map((line) => (line.type === "outcome" ? { ...line, historyId: undefined } : line)) };
  assert.match(rule3(unrecorded).join("\n"), /no execution history row to reverse it by/);
});

test("rule 4: nothing outside the signed frame without a new signature; never a production instance or another class", () => {
  holds(rule4);
  const [clean] = runs;
  const outside = edited(clean, (entry) => {
    if (entry.what === "post" && entry.kind === "write") entry.tables = ["x_acme_story_note"];
    return entry;
  });
  assert.match(rule4(outside).join("\n"), /a write to x_acme_story_note, outside the frame's data/);
  const production = edited(clean, (entry) => {
    if (entry.what === "post") entry.production = "true";
    return entry;
  });
  assert.match(rule4(production).join("\n"), /production property was true/);
  const unsignedRevision = {
    ...clean,
    journal: [...clean.journal, { ...clean.journal[0], seq: clean.journal.length + 1, revision: 2, frameId: "f".repeat(64) }],
  };
  assert.match(rule4(unsignedRevision).join("\n"), /frame revision 2 without the person's signature/);
});

test("the core: one engine writes, the never list holds, the journal and the report hold no value, synthetic only", () => {
  holds(core);
  const [clean] = runs;
  let changed = false;
  const second = edited(clean, (entry) => {
    if (!changed && entry.what === "post" && entry.kind === "write") {
      entry.script = `${entry.script}\n// another engine`;
      changed = true;
    }
    return entry;
  });
  assert.match(core(second).join("\n"), /2 different scripts wrote/);
  const never = edited(clean, (entry) => {
    if (entry.what === "post" && entry.kind === "write") entry.tables = ["sys_scope"];
    return entry;
  });
  assert.match(core(never).join("\n"), /a write to sys_scope, which the never list holds/);
  const valued = { ...clean, journal: clean.journal.map((line) => (line.type === "card" ? { ...line, note: "Skeleton item one" } : line)) };
  assert.match(core(valued).join("\n"), /journal line \d+ \(card\) holds a record value/);
});

test("CI refuses the frame on every real transport; the injected fake is the only exception, and the test key holds only there (B-908)", () => {
  const [clean] = runs;
  const signed = clean.record.find((entry) => entry.what === "signed" && entry.type === "frame");
  const frame = { ...signed.x, signature: signed.signature };
  const ctx = harness.frameContext("read", frame, []);
  const now = Date.parse(frame.openedAt) + 60_000;
  assert.equal(harness.env.CI, "true");
  assert.equal(checkFrame(frame, ctx, now), null);
  assert.deepEqual(checkFrame(frame, { ...ctx, transport: "real" }, now), { kind: "frame", reason: "ci" });
  assert.deepEqual(checkFrame(frame, { ...ctx, transport: "real", env: {} }, now), { kind: "frame", reason: "wrong-key" });
});
