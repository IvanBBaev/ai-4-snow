// B-903, the walking skeleton (the offline Story v0; OD-51 I4-Q4, OD-52 I4-F2, OD-66 E6-Q2): S0, then S1, end to end on
// the fake runtime through `main(argv, io, deps)` with B-919's seam, the story modules that are not built yet standing in
// as their fakes (test/support/story-ports.mjs). A mutant per step, a stop between any two steps, no seam and no story,
// and no environment switch in src/story/**. Every story item keeps this file green.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { s0, s1, stepsOf } from "../../build/story/flow.js";
import { DOCUMENTATION, PROFILE, createHarness, mutate, reconciles, runStory, violations } from "../support/story-deps.mjs";
import { PORTS } from "../support/story-ports.mjs";
import { SCHEMAS } from "../support/schema.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const STORIES = [s0(), s1(DOCUMENTATION)];

/** The spine's events a clean run leaves (story-v1 §5; B-907's families), in the order of the flow's steps. */
function spineEvents(story) {
  const events = {
    "frame-open": ["frame"],
    preview: ["preview", "card"],
    approve: ["approval"],
    apply: ["intent", "posting", "outcome", "ledger"],
    verify: ["verify"],
    stop: ["stop"],
    resume: ["resume"],
    decide: ["decide"],
    "frame-close": ["close"],
  };
  return stepsOf(story).flatMap((step) => (step.refused ? [] : (events[step.name] ?? [])));
}

/** S0, then S1, on one fake instance: run once, and read by every test that needs a clean run. */
let shared;
const clean = () =>
  (shared ??= (async () => {
    const harness = await createHarness();
    const runs = [];
    for (const story of STORIES) runs.push(await harness.run(story));
    return { harness, runs };
  })());

const postsOf = (run, verb) => run.record.filter((entry) => entry.what === "post" && (verb === undefined || entry.verb === verb));
const answerOf = (run, name) => run.flow.records.find((record) => record.step.name === name)?.answer;

test("S0, then S1, reach closed through main(argv, io, deps) only, with the spine's events, one write POST per card and one CHECK per step", async () => {
  const { harness, runs } = await clean();
  for (const [index, story] of STORIES.entries()) {
    const run = runs[index];
    assert.deepEqual(violations(run), {}, story.story);
    assert.ok(run.fakes.length > 0 && run.fakes.every(({ module, item }) => PORTS[module]?.item === item));
    for (const { step, argv, answer } of run.flow.records.filter((record) => record.answer !== null))
      assert.equal(answer.exit, step.refused ? 3 : 0, `${argv.join(" ")}: ${JSON.stringify(answer.output)}`);
    const status = answerOf(run, "status").output;
    assert.equal(status.frame.state, "closed", story.story);
    assert.deepEqual(
      status.steps.map(({ step, state }) => [step, state]),
      story.cards.map(({ step }) => [step, "verified"]),
    );
    assert.deepEqual(
      run.journal.map((line) => line.type),
      spineEvents(story),
    );
    // Every POST went through the seam's transport inside an invocation of main(); fetch never ran.
    assert.ok(postsOf(run).every((post) => post.argv !== null));
    for (const card of story.cards) {
      const hash = run.flow.cards[card.step];
      assert.equal(postsOf(run).filter((post) => post.kind === "write" && post.argv.includes(hash)).length, 1, `${story.story} ${card.step}: one write POST`);
      assert.equal(run.journal.filter((line) => line.type === "verify" && line.step === card.step).length, 1, `${story.story} ${card.step}: one CHECK`);
    }
    assert.equal(postsOf(run).filter((post) => post.kind === "write").length, story.cards.length);
    assert.equal(postsOf(run, "story verify").length, story.cards.length);
  }
  assert.equal(harness.fetches, 0);
});

test("S0 rehearses the stop (the agent's preview refused, zero POSTs, the person's signed resume) and the rollback by the plan", async () => {
  const {
    harness,
    runs: [run],
  } = await clean();
  const refused = run.flow.records.find((record) => record.step.refused);
  assert.equal(refused.answer.output.failure, "stopped");
  assert.equal(refused.answer.output.ran, "no");
  assert.equal(refused.answer.output.await.who, "person");
  const same = (entry) => entry.what === "invoke" && JSON.stringify(entry.argv) === JSON.stringify(refused.argv);
  const from = run.record.findIndex(same);
  const to = run.record.findIndex((entry, at) => at > from && entry.what === "answer");
  assert.deepEqual(
    run.record.slice(from, to).filter((entry) => entry.what === "post"),
    [],
    "the refused preview sent nothing",
  );
  const plan = answerOf(run, "rollback-plan").output.rollback;
  assert.deepEqual(
    plan.map(({ step }) => step),
    ["c3", "c2", "c1"],
    "the rollback plan is LIFO",
  );
  const removed = run.journal.find((line) => line.type === "outcome" && line.step === "c3");
  assert.equal(plan[0].historyId, removed.historyId);
  // The person's rollback of the remove puts item three back; the decision is signed and journaled.
  assert.equal(harness.runtime.rows("x_acme_story_item").filter((row) => /^Skeleton item/.test(row.short_description)).length, 3);
  assert.ok(run.record.some((entry) => entry.what === "ui" && entry.action === "rollback" && entry.writes > 0));
  assert.equal(run.journal.find((line) => line.type === "decide")?.as, "rolled-back");
});

test("a step's name is its change set's file name: story preview gives it in its answer and on the card, and every journal line of the step carries it (FIX-236)", async () => {
  const { runs } = await clean();
  for (const [index, story] of STORIES.entries()) {
    const run = runs[index];
    const names = story.cards.map(({ step }) => step);
    for (const step of names) {
      const preview = run.flow.records.find((record) => record.step.name === "preview" && record.step.step === step && !record.step.refused);
      assert.ok(preview.argv[preview.argv.indexOf("--changes") + 1].endsWith(`changes/${step}.json`), preview.argv.join(" "));
      assert.equal(preview.answer.output.step, step, `${story.story} ${step}: the answer`);
      assert.ok(SCHEMAS["story-preview"](preview.answer.output), JSON.stringify(SCHEMAS["story-preview"].errors));
      assert.ok(
        run.record.some((entry) => entry.what === "shown" && entry.verb === "story approve" && entry.text.includes(`step "${step}"`)),
        `${story.story} ${step}: on the card the person signs`,
      );
      const types = run.journal.filter((line) => line.step === step).map((line) => line.type);
      for (const type of ["preview", "card", "approval", "intent", "posting", "outcome", "verify"])
        assert.ok(types.includes(type), `${story.story} ${step}: its ${type} line`);
    }
    // No line names a step that is not one of the story's change sets (a decision's line may name a row).
    assert.deepEqual(
      run.journal.filter((line) => typeof line.step === "string" && line.type !== "decide" && !names.includes(line.step)),
      [],
    );
  }
});

test("--decide refuses a step name the story does not have, and story preview a change set that is not changes/<step>.json in the story's folder, with zero requests (FIX-236)", async () => {
  const { harness, run } = await runStory(s0());
  const folder = path.join(harness.cwd, ".ai4snow", "stories", run.story);
  const posts = () => harness.record.filter((entry) => entry.what === "post").length;
  const before = posts();
  const decided = await harness.invoke(["story", "approve", run.story, "--decide", "c9", "--as", "applied", "--reason", "no such step"]);
  assert.deepEqual([decided.exit, decided.output.failure], [64, "usage"], JSON.stringify(decided.output));
  assert.match(decided.output.message, /\bc9\b/);
  const changeSet = readFileSync(path.join(folder, "changes", "c2.json"), "utf8");
  for (const [where, name] of [
    ["other", "c2.json"],
    [path.join("changes", "sub"), "c2.json"],
    ["changes", "C2.json"],
    ["changes", "c 2.json"],
    ["changes", "c2.txt"],
  ]) {
    mkdirSync(path.join(folder, where), { recursive: true });
    writeFileSync(path.join(folder, where, name), changeSet);
    const previewed = await harness.invoke(["story", "preview", run.story, "--changes", path.join(".ai4snow", "stories", run.story, where, name)]);
    assert.deepEqual([previewed.exit, previewed.output.failure], [64, "usage"], `${where}/${name}: ${JSON.stringify(previewed.output)}`);
  }
  assert.equal(posts(), before, "nothing was sent");
});

test("a step's name takes a new card while none of its cards posted, which voids the earlier card, and refuses one after it posted (FIX-236)", async () => {
  const steps = stepsOf(s0());
  const at = (name, step) => steps.findIndex((entry) => entry.name === name && entry.step === step && !entry.refused);
  const changes = (id, step) => path.join(".ai4snow", "stories", id, "changes", `${step}.json`);
  const preview = (harness, id, step) => harness.invoke(["story", "preview", id, "--changes", changes(id, step), "-i", PROFILE.name]);
  // Stopped before the person signed c1's card, then resumed: a fresh card for c1 keeps the name and voids the first,
  // which is then never signed, and c1 stays one step. A fresh preview of the first card's change set is that card
  // again, live, and voids the second.
  {
    const { harness, run } = await runStory(s0(), { stopBefore: at("approve", "c1") });
    assert.equal((await harness.invoke(["story", "frame", run.story, "resume"])).exit, 0);
    const file = path.join(harness.cwd, changes(run.story, "c1"));
    const original = readFileSync(file, "utf8");
    const doc = JSON.parse(original);
    doc.phase = `${doc.phase}-b`;
    writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
    const again = await preview(harness, run.story, "c1");
    assert.deepEqual([again.exit, again.output.step], [0, "c1"], JSON.stringify(again.output));
    assert.notEqual(again.output.card, run.flow.cards.c1, "a new card");
    const posts = harness.record.filter((entry) => entry.what === "post").length;
    const old = await harness.invoke(["story", "approve", run.story, "--card", run.flow.cards.c1]);
    assert.deepEqual([old.exit, old.output.failure], [3, "precondition"], JSON.stringify(old.output));
    assert.equal(harness.record.filter((entry) => entry.what === "post").length, posts, "the void card sent nothing");
    const status = (await harness.invoke(["story", "status", run.story])).output;
    assert.deepEqual(
      status.steps.map(({ step, state }) => [step, state]),
      [["c1", "previewed"]],
    );
    writeFileSync(file, original);
    const back = await preview(harness, run.story, "c1");
    assert.deepEqual([back.exit, back.output.card], [0, run.flow.cards.c1], JSON.stringify(back.output));
    const second = await harness.invoke(["story", "approve", run.story, "--card", again.output.card]);
    assert.deepEqual([second.exit, second.output.failure], [3, "precondition"], JSON.stringify(second.output));
    const signed = await harness.invoke(["story", "approve", run.story, "--card", run.flow.cards.c1]);
    assert.equal(signed.exit, 0, JSON.stringify(signed.output));
  }
  // c1 posted and verified: its name takes no new card, and new work is a new file; c2 previews.
  {
    const { harness, run } = await runStory(s0(), { stopBefore: at("preview", "c2") });
    assert.equal((await harness.invoke(["story", "frame", run.story, "resume"])).exit, 0);
    const refused = await preview(harness, run.story, "c1");
    assert.deepEqual([refused.exit, refused.output.failure], [64, "usage"], JSON.stringify(refused.output));
    assert.match(refused.output.message, /\bc1\b/);
    const next = await preview(harness, run.story, "c2");
    assert.deepEqual([next.exit, next.output.step], [0, "c2"], JSON.stringify(next.output));
  }
});

test("removing a step fails an invariant: the signature, the preview, the CHECK and any journal line", async () => {
  const {
    runs: [run],
  } = await clean();
  assert.deepEqual(violations(run), {});
  for (const step of ["signature", "preview", "check"]) assert.ok("rule 2" in violations(mutate(run, step)), `without the ${step}`);
  for (const { seq, type } of run.journal) assert.ok("rule 3" in violations(mutate(run, { line: seq })), `without journal line ${seq} (${type})`);
});

/**
 * Where a stop goes: S0 before each of its steps up to the close, so every pair of step kinds the flow has (the
 * rehearsals' among them); S1, whose cards repeat those kinds, before the frame, around its first card's apply and
 * CHECK, at the phase from `config` to `data`, and before the close.
 */
function stopPoints(story) {
  const steps = stepsOf(story);
  const at = (name, step) => steps.findIndex((entry) => entry.name === name && (step === undefined || entry.step === step));
  const close = at("frame-close");
  if (story.story === "s0") return Array.from({ length: close }, (_, index) => index + 1);
  return [at("frame-open"), at("apply", "c1"), at("verify", "c1"), at("changes", "c5"), close];
}

for (const story of STORIES) {
  const steps = stepsOf(story);
  for (const at of stopPoints(story)) {
    const where = `${story.story}, stopped before step ${at} (${steps[at].name}${steps[at].step === undefined ? "" : ` ${steps[at].step}`})`;
    test(`a stop between two steps ends in stopped, with no later agent POST but the CLI's reconciliation read: ${where}`, async () => {
      const { run } = await runStory(story, { stopBefore: at });
      assert.deepEqual(violations(run), {}, where);
      const stop = run.record.findIndex((entry) => entry.what === "invoke" && entry.argv.includes("the stop invariant"));
      assert.ok(stop >= 0, where);
      // B-906's matrix: only the CHECK of a step that waits for it reads after a stop; it writes nothing.
      assert.deepEqual(
        run.record.slice(stop).filter((entry) => entry.what === "post" && entry.actor === "agent" && !reconciles(entry)),
        [],
        where,
      );
      for (const { step, answer } of run.flow.records.filter((record) => record.index >= at && record.answer !== null && record.step.actor === "agent"))
        if (["preview", "apply"].includes(step.name)) assert.equal(answer.exit, 3, `${where}: ${step.name} refused`);
      assert.equal(answerOf(run, "status").output.frame.state, "stopped", where);
    });
  }
}

test("the stop points cover every pair of step kinds of both flows: S0's every gap, S1's sample", () => {
  const pair = (steps, at) => `${steps[at - 1].name} > ${steps[at].name}`;
  const covered = new Set(STORIES.flatMap((story) => stopPoints(story).map((at) => pair(stepsOf(story), at))));
  for (const story of STORIES) {
    const steps = stepsOf(story);
    const close = steps.findIndex((step) => step.name === "frame-close");
    for (let at = 1; at <= close; at += 1) assert.ok(covered.has(pair(steps, at)), `${story.story}: ${pair(steps, at)}`);
  }
});

test("after a stop the CLI's reconciliation read still runs: the CHECK of an applied step, and no preview or apply", async () => {
  const steps = stepsOf(s0());
  const { run } = await runStory(s0(), { stopBefore: steps.findIndex((step) => step.name === "verify") });
  assert.deepEqual(violations(run), {});
  assert.equal(run.journal.find((line) => line.type === "verify")?.result, "verified");
  const stop = run.journal.find((line) => line.type === "stop");
  assert.ok(run.journal.find((line) => line.type === "verify").seq > stop.seq, "the CHECK ran after the stop");
  assert.ok(!run.journal.some((line) => line.seq > stop.seq && ["preview", "posting"].includes(line.type)));
  const check = run.flow.records.find((record) => record.step.name === "verify").answer.output;
  assert.deepEqual([check.result, check.await.who], ["verified", "person"], "the CHECK's answer waits for the person's resume");
  assert.equal(answerOf(run, "status").output.frame.state, "stopped");
});

test("story new writes only below the working folder's .ai4snow/, nothing in the data folder (write class ai4snow)", async () => {
  const harness = await createHarness();
  const { exit } = await harness.invoke(["story", "new", "s9"]);
  assert.equal(exit, 0);
  assert.ok(existsSync(path.join(harness.cwd, ".ai4snow", "stories", "s9", "plan.md")));
  assert.ok(!existsSync(path.join(harness.dataDir, "stories")));
});

test("without deps.story every story entry refuses not-built B-930, with zero requests", async () => {
  const { harness, run } = await runStory(s0(), { seam: false });
  const answered = run.flow.records.filter((record) => record.answer !== null);
  assert.deepEqual([...new Set(answered.map(({ argv }) => argv[1]))].sort(), [
    "apply",
    "approve",
    "frame",
    "new",
    "preview",
    "report",
    "status",
    "stop",
    "verify",
  ]);
  for (const { argv, answer } of answered) {
    assert.equal(answer.exit, 3, argv.join(" "));
    assert.deepEqual([answer.output.reason, answer.output.notBuilt, answer.output.ran], ["not-built", "B-930", "no"], argv.join(" "));
  }
  assert.deepEqual(postsOf(run), []);
  assert.equal(harness.fetches, 0);
  assert.deepEqual(run.journal, []);
});

const walk = (dir) =>
  readdirSync(path.join(root, dir)).flatMap((entry) => {
    const rel = `${dir}/${entry}`;
    return statSync(path.join(root, rel)).isDirectory() ? walk(rel) : rel.endsWith(".ts") ? [rel] : [];
  });
/**
 * The `process` module in the code, by TypeScript's own parse: an identifier named `process`, or a string that names the
 * module (`"process"`, `"node:process"`: an import, `import()`, `require()`, an element access). A comment's or a longer
 * string's word never counts.
 */
function namesProcess(text) {
  const source = ts.createSourceFile("check.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let found = false;
  const visit = (node) => {
    if (ts.isIdentifier(node) && node.text === "process") found = true;
    else if (ts.isStringLiteralLike(node) && (node.text === "process" || node.text === "node:process")) found = true;
    else ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}
const SWITCH = (text) => namesProcess(text) || text.includes("AI4SNOW_EXPERIMENTAL");

test("src/story/** names no process and no AI4SNOW_EXPERIMENTAL: the story comes in through the seam, never a switch", () => {
  const files = walk("src/story");
  assert.ok(files.includes("src/story/flow.ts"));
  for (const file of files) assert.ok(!SWITCH(readFileSync(path.join(root, file), "utf8")), file);
  for (const planted of [
    "process.env.CI",
    'process["env"]',
    "const { env } = process;",
    "process?.env",
    "globalThis.process",
    'const s = "a//b"; const p = process.env;',
    "const url = `${scheme}//${process.env.HOST}`;",
    'const glob = "stories/*.json";\nconst home = process.env.AI4SNOW_HOME;\n/** a doc */',
    'import { env } from "node:process";\nconst ci = env.CI;',
    'import * as p from "node:process";\nconst ci = p.env.CI;',
    'const { env } = await import("node:process");',
    'const ci = globalThis["process"].env.CI;',
    "const on = 'AI4SNOW_EXPERIMENTAL';",
  ])
    assert.ok(SWITCH(planted), planted);
  for (const prose of ["// the process that holds the session\nconst a = 1;", 'throw new Error("another ai-4-snow process holds the story lease");'])
    assert.ok(!SWITCH(prose), prose);
});

test("each port of the skeleton is a stub that names its item, and its fake holds every export (the item that fills it deletes its row)", () => {
  for (const [name, { item, fake }] of Object.entries(PORTS)) {
    const source = readFileSync(path.join(root, "src", `${name}.ts`), "utf8");
    assert.ok(source.includes(`notBuilt("${item}")`), `${item} filled ${name}: delete its row in test/support/story-ports.mjs`);
    const exports = [
      ...readFileSync(path.join(root, "build", `${name}.js`), "utf8").matchAll(/^export (?:const|let|var|class|(?:async )?function\*?) ([A-Za-z_$][\w$]*)/gm),
    ];
    assert.ok(exports.length > 0, name);
    for (const [, key] of exports) assert.ok(key in fake, `the fake of ${name} lacks ${key}`);
  }
});
