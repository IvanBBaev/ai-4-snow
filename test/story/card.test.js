// The card (B-912): its limits, its goldens (S0's three cards and S1's UI policy), the inputs its
// hash binds, and its escaping. The goldens under test/golden/cards/ are rewritten with
// UPDATE_GOLDEN=1 (npm run golden:update); review the diff, it is what the person reads.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { H } from "../../build/canon.js";
import { build, cardHash, check, code, text, view } from "../../build/story/card.js";
import { s0, s1 } from "../../build/story/flow.js";
import { SIGNATURE_LABEL } from "../../build/story/labels.js";
import { render } from "../../build/story/render.js";
import { frame } from "./fakes/examples.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const goldens = path.join(root, "test", "golden", "cards");
const HOUR = 60 * 60 * 1000;
const NOW = Date.parse("2030-01-02T00:00:00.000Z");
const DOCUMENTATION = "d0c0000000000000000000000000d0c0";

const insertId = (table, ref) => H("insert-id", [frame.storyUid, table, ref]).slice(0, 32);
const tableOf = (cards, ref) => cards.flatMap((card) => card.ops).find((op) => op.op === "insert" && op.ref === ref)?.table;

/** A flow card as the preview verb hands it to `build`: B-911's manifest from the flow's own values, the key 23 h old. */
function inputOf(story, step, overrides = {}) {
  const card = story.cards.find((each) => each.step === step);
  const changeSet = { changeset: 1, story: story.story, phase: card.phase, kind: card.kind, ops: card.ops };
  const before = { state: "draft", label: "", hint: "" };
  // B-911 reads a target's display value; the fixture takes it from the story's insert of that ref.
  const inserted = (ref) => story.cards.flatMap((each) => each.ops).find((op) => op.op === "insert" && op.ref === ref)?.values;
  const records = card.ops.map((op) => {
    const ref = op.op === "insert" ? op.ref : "ref" in op.target ? op.target.ref : null;
    const sysId = op.op === "insert" ? insertId(op.table, op.ref) : "sysId" in op.target ? op.target.sysId : insertId(tableOf(story.cards, ref), ref);
    return {
      op: op.op,
      table: op.table,
      ref,
      name: String((op.op === "insert" ? op.values : (inserted(ref) ?? op.values))?.short_description ?? op.values?.label ?? op.values?.name ?? ref),
      sysId,
      application: "Acme Story",
      fields: Object.entries(op.values ?? {}).map(([field, after]) => ({ field, before: op.op === "insert" ? null : (before[field] ?? null), after })),
      modCount: op.op === "insert" ? null : 1,
      reversibility: "R1",
      capture: op.table,
    };
  });
  const refs = card.ops.flatMap((op) => [
    ...(op.op !== "insert" && "ref" in op.target ? [op.target.ref] : []),
    ...Object.values(op.values ?? {}).flatMap((v) => (v !== null && typeof v === "object" ? [v.ref] : [])),
  ]);
  const own = new Set(card.ops.filter((op) => op.op === "insert").map((op) => op.ref));
  const dependsOn = story.cards
    .filter((other) => other.step !== step && other.ops.some((op) => op.op === "insert" && refs.includes(op.ref) && !own.has(op.ref)))
    .map((other) => other.step);
  return {
    story: story.story,
    step,
    frame: { ...frame, story: story.story },
    changeSet,
    records,
    effects: { businessRules: [], flows: [], notifications: [], dataPolicies: [] },
    verdict: "pass",
    key: { fp: "SHA256:abcdefghijklmnop", createdAt: NOW - 23 * HOUR },
    now: NOW,
    dependsOn,
    parameters: {},
    versions: { cli: "0.1.0", kinds: 1 },
    knowledgeCoverage: null,
    ...overrides,
  };
}

const tooLarge = (error) =>
  error.exit === 64 && error.failure === "input" && error.details?.kind === "card-too-large" && /split the change set/.test(error.hint);
const lineCount = (rendered) => rendered.split("\n").length - 1;

test("goldens: S0's three cards and S1's UI policy keep within 40 lines and 2 KB, carry every fixed line and NEW KEY with a key 23 h old (AC 2)", () => {
  const cases = [
    ["s0-c1", inputOf(s0(), "c1")],
    ["s0-c2", inputOf(s0(), "c2")],
    ["s0-c3", inputOf(s0(), "c3")],
    [
      "s1-c3",
      inputOf(s1(DOCUMENTATION), "c3", {
        effects: { businessRules: ["Validate UI policy", "Sync UI policy actions"], flows: [], notifications: [], dataPolicies: [] },
      }),
    ],
  ];
  for (const [name, input] of cases) {
    const card = build(input);
    const rendered = render(card);
    assert.equal(rendered, text(card));
    assert.ok(lineCount(rendered) <= 40 && Buffer.byteLength(rendered) <= 2048, `${name}: ${lineCount(rendered)} lines, ${Buffer.byteLength(rendered)} bytes`);
    for (const fixed of [
      /^NEW KEY: /m,
      /^Not shown: /m,
      /^effects not evaluated: business rules \d+.*; flows \d+.*; notifications \d+.*; data policies \d+/m,
      /^detects concurrent edits; not atomic$/m,
      /^knowledge coverage: not computed$/m,
    ])
      assert.match(rendered, fixed, `${name}: ${fixed}`);
    assert.equal(rendered.split("\n").slice(-4, -1).join(" "), SIGNATURE_LABEL, `${name}: the signature label as the footer`);
    assert.match(rendered, new RegExp(`^CARD ${code(cardHash(card))} · card ${cardHash(card).slice(0, 12)}\n`));
    const file = path.join(goldens, `${name}.txt`);
    if (process.env.UPDATE_GOLDEN === "1") {
      mkdirSync(goldens, { recursive: true });
      writeFileSync(file, rendered);
    }
    assert.equal(rendered, readFileSync(file, "utf8"), `${name}: the golden (UPDATE_GOLDEN=1 rewrites it)`);
  }
  assert.doesNotMatch(render(build(inputOf(s0(), "c1", { key: { fp: "SHA256:abcdefghijklmnop", createdAt: NOW - 25 * HOUR } }))), /NEW KEY/);
});

test("limits: two kinds or 11 operations are card-too-large offline, before any POST; a 10-operation card past 40 lines or 2 KB is too (AC 1)", () => {
  const base = inputOf(s0(), "c1");
  const insert = (i, values) => ({ op: "insert", table: "x_acme_story_item", ref: `r${i}`, values });
  const set = (ops) => ({ ...base.changeSet, ops });
  const kinds = (map) => (table) => ({ kind: map[table] ?? "data", stage: "v1", reversibility: "R1" });
  assert.throws(() => check(set(Array.from({ length: 11 }, (_, i) => insert(i, { short_description: "x" }))), kinds({})), tooLarge);
  assert.throws(() => check(set([insert(1, {}), { ...insert(2, {}), table: "sys_choice" }]), kinds({ sys_choice: "config" })), tooLarge);
  assert.throws(
    () => check(set([{ ...insert(1, {}), table: "sys_scope" }]), kinds({ sys_scope: "never" })),
    (error) => error.exit === 64 && /never in kinds\.v1/.test(error.message),
  );
  check(set(Array.from({ length: 10 }, (_, i) => insert(i, {}))), kinds({}));

  const recordsOf = (ops) =>
    ops.map((op) => ({
      ...base.records[0],
      ref: op.ref,
      sysId: insertId(op.table, op.ref),
      fields: Object.entries(op.values).map(([field, after]) => ({ field, before: null, after })),
    }));
  const many = Array.from({ length: 10 }, (_, i) => insert(i, { short_description: `item ${i}`, state: "draft", number: i }));
  assert.throws(
    () => build({ ...base, changeSet: set(many), records: recordsOf(many) }),
    (error) => tooLarge(error) && /lines, at most 40/.test(error.message),
  );
  const wide = Array.from({ length: 3 }, (_, i) => insert(i, { short_description: "w".repeat(250), description: "v".repeat(250) }));
  assert.throws(
    () => build({ ...base, changeSet: set(wide), records: recordsOf(wide) }),
    (error) => tooLarge(error) && /bytes, at most 2048/.test(error.message),
  );
});

test("the hash binds every input: a sys_mod_count, the key, the CLI and kinds.v1 versions, dependsOn and the order of the operations (AC 3)", () => {
  const base = inputOf(s0(), "c2");
  const hash = cardHash(build(base));
  const variants = {
    "a sys_mod_count": { records: base.records.map((record) => ({ ...record, modCount: 2 })) },
    keyFp: { key: { ...base.key, fp: "SHA256:qrstuvwxyzabcdef" } },
    "the CLI's version": { versions: { ...base.versions, cli: "0.1.1" } },
    "kinds.v1's version": { versions: { ...base.versions, kinds: 2 } },
    dependsOn: { dependsOn: [] },
    "the verdict": { verdict: "warn" },
    "the instance's build": { frame: { ...base.frame, instance: { ...base.frame.instance, build: "demo-build 2" } } },
  };
  for (const [what, change] of Object.entries(variants)) assert.notEqual(cardHash(build({ ...base, ...change })), hash, what);

  const three = inputOf(s0(), "c1");
  const swapped = {
    ...three,
    changeSet: { ...three.changeSet, ops: [three.changeSet.ops[1], three.changeSet.ops[0], three.changeSet.ops[2]] },
    records: [three.records[1], three.records[0], three.records[2]],
  };
  const [card, other] = [build(three), build(swapped)];
  assert.notEqual(cardHash(other), cardHash(card));
  assert.deepEqual(
    other.records.map((record) => record.sysId),
    swapped.records.map((record) => record.sysId),
    "the card lists the operations in the manifest's order",
  );
  assert.ok(other.lines.findIndex((line) => line.includes('ref "i2"')) < other.lines.findIndex((line) => line.includes('ref "i1"')));
});

test("escaping: a bidi override or a control character in a record name renders escaped; a homoglyph or capital table name is refused (AC 4)", () => {
  const base = inputOf(s0(), "c1");
  const name = 'Invoice \u202Egnp.exe\u0007 \u2028done\t"quoted" \\u202e';
  const rendered = render(
    build({ ...base, records: base.records.map((record, i) => (i === 0 ? { ...record, name, application: "Acme\u200B Story" } : record)) }),
  );
  assert.ok(!/[\u202E\u0007\u2028\t\u200B]/.test(rendered), "no raw bidi, control, separator, tab or zero-width character");
  assert.match(rendered, /"Invoice \\u202egnp\.exe\\u0007 \\u2028done\\u0009\\"quoted\\" \\\\u202e"/);
  assert.match(rendered, /app "Acme\\u200b Story"/);
  for (const table of ["x_\u0430cme_story_item", "X_acme", "x-acme", ""]) {
    const records = base.records.map((record, i) => (i === 0 ? { ...record, table } : record));
    assert.throws(
      () => build({ ...base, records }),
      (error) => error.exit === 64 && /name .* is not/.test(error.message),
      JSON.stringify(table),
    );
  }
  const fields = base.records.map((record, i) => (i === 0 ? { ...record, fields: [{ field: "short_descript\u0131on", before: null, after: "x" }] } : record));
  assert.throws(() => build({ ...base, records: fields }), /field name/);
});

test("values: one over 256 characters shows by hash and length under Not shown; a class but synthetic is refused; effects list three names and count the rest", () => {
  const base = inputOf(s0(), "c1");
  const long = base.records.map((record, i) =>
    i === 0 ? { ...record, fields: [{ field: "short_description", before: null, after: "x".repeat(257) }] } : record,
  );
  const rendered = render(build({ ...base, records: long }));
  assert.match(rendered, /short_description = \(sha256 [0-9a-f]{12}, 257 characters\)/);
  assert.match(rendered, /^Not shown: 1 value, by hash and length$/m);
  for (const cls of ["internal", "confidential"])
    assert.throws(
      () => build({ ...base, frame: { ...base.frame, class: cls } }),
      (error) => error.exit === 64 && /synthetic frames only/.test(error.message),
      cls,
    );
  const effects = { businessRules: ["a", "b", "c", "d", "e"], flows: ["f"], notifications: [], dataPolicies: [] };
  assert.match(render(build({ ...base, effects })), /business rules 5 \("a", "b", "c", \+2 more\); flows 1 \("f"\); notifications 0; data policies 0/);
});

test("the code is the hash's first 30 bits in RFC 4648 base32, and the agent's view stays within 2 KB with the instance's text untrusted", () => {
  assert.equal(code("0".repeat(64)), "AAAAAA");
  assert.equal(code("f".repeat(64)), "777777");
  assert.equal(code(`0842${"0".repeat(60)}`), "BBBAAA");
  const card = build(inputOf(s1(DOCUMENTATION), "c3"));
  const agent = view(card);
  assert.ok(Buffer.byteLength(JSON.stringify(agent)) <= 2048);
  assert.deepEqual([agent.card, agent.code, agent.untrusted], [cardHash(card), code(cardHash(card)), ["records"]]);
  assert.equal(agent.lines, lineCount(render(card)));
});

test("the signature label is GRC's exact text from the Story v1 specification", () => {
  const spec = readFileSync(path.join(root, "docs", "story", "story-v1.md"), "utf8");
  assert.equal(/^- Signature: "(.+)" \(OD-53 I4-U9\)$/m.exec(spec)?.[1], SIGNATURE_LABEL);
});
